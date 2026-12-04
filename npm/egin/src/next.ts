// Next.js integration, in two pieces:
//
//   // next.config.ts: `next dev` and `next start` run `egin serve` for the agent in this app
//   import { withEgin } from "egin-ts/next";
//   export default withEgin({});
//
//   // app/egin/[...path]/route.ts: the browser's /egin/* calls go to that server
//   export { GET, POST, DELETE } from "egin-ts/next";
//
// On Vercel there is no process to run `egin serve` in, so a build there runs each session as a Vercel
// Workflow run instead, in the app's own functions: withEgin adds Workflow's build and points the route's
// imports at "egin-ts/next/workflow", which answers the same routes. That needs the `workflow` package
// and nothing else. EGIN_RUNTIME ("serve" or "workflow") picks one outright.
//
// To use an agent that runs elsewhere, set EGIN_URL (and EGIN_TOKEN): withEgin then starts nothing,
// and the route handler forwards there. For per-user sessions, use `createHandler` with `user`.
import { createProxy } from "./proxy.js";

// Never called. Workflow's compiler finds an app's workflows by following its imports from the route files,
// and doesn't see the alias withEgin adds; this import is the one it follows to egin's session workflow.
// Bundlers skip it, so an app that never runs on Workflow needs no `workflow` package.
// ponytail: relies on that scan reading imports as text with comments stripped (@workflow/builders 5.7
// fast-discovery); if it stops finding the session, re-export "egin-ts/workflow/session" from the app.
function forWorkflowDiscovery() {
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "./next-workflow.js");
}
void forWorkflowDiscovery;

const LOCAL = "http://127.0.0.1:8787";

export interface HandlerOptions {
  /** The path the route is mounted at, such as "/api/egin". Found from the URL when left out. */
  prefix?: string;
  /**
   * The signed-in user's id, from your own session check. Each user then reaches only their own
   * sessions. Return nothing to refuse the request with 401. Leave `user` out for a single-user app.
   */
  user?: (request: Request) => string | null | undefined | Promise<string | null | undefined>;
}

/** The route handler for /egin/*: a proxy to `egin serve` at EGIN_URL, or to the one withEgin runs.
 * A local server that is not there (the one withEgin found was a restarted `next dev`'s, gone with
 * it) is started and the request tried once more. */
export function createHandler(options: HandlerOptions = {}): (request: Request) => Promise<Response> {
  const proxy = createProxy({ target: process.env.EGIN_URL ?? LOCAL, token: process.env.EGIN_TOKEN, ...options });
  return async (request) => {
    if (process.env.EGIN_URL) return proxy(request);
    try {
      return await proxy(request.clone());
    } catch (e) {
      if (!String((e as { cause?: { code?: string } }).cause?.code).includes("ECONNREFUSED")) throw e;
      await ensureServer(process.env.EGIN_AGENT_DIR ?? ".");
      return proxy(request);
    }
  };
}

const handler = createHandler();
export { handler as GET, handler as POST, handler as DELETE };

export interface WithEginOptions {
  /** The agent folder, or the app that holds it in agent/. Defaults to the app's own folder. */
  agent?: string;
}

type ConfigOrFn<C> = C | ((phase: string, context: unknown) => C | Promise<C>);

/** Wraps a Next.js config so `next dev` and `next start` also run `egin serve` for this app's agent,
 * and so a build on Vercel runs sessions as Vercel Workflow runs instead. */
export function withEgin<C>(config: ConfigOrFn<C>, options: WithEginOptions = {}) {
  const agent = options.agent ?? ".";
  return async (phase: string, context: unknown): Promise<C> => {
    const resolved = typeof config === "function" ? await (config as (p: string, c: unknown) => C | Promise<C>)(phase, context) : config;
    const runtime = process.env.EGIN_RUNTIME ?? (process.env.VERCEL && !process.env.EGIN_URL ? "workflow" : "serve");
    if (runtime === "workflow") return onWorkflow(resolved, agent, phase, context);
    if ((phase === "phase-development-server" || phase === "phase-production-server") && !process.env.EGIN_URL) {
      // Kept for the route handler, which starts the server itself if it ever finds it gone.
      process.env.EGIN_AGENT_DIR = agent;
      await ensureServer(agent);
    }
    return resolved;
  };
}

type Config = {
  env?: Record<string, string>;
  outputFileTracingIncludes?: Record<string, string[]>;
  turbopack?: { resolveAlias?: Record<string, unknown> };
  webpack?: (config: { resolve: { alias: Record<string, unknown> } }, context: unknown) => unknown;
};

/** The config for sessions as Workflow runs: Workflow's build, the route's "egin-ts/next" pointed at
 * "egin-ts/next/workflow", the agent folder named for it, and the agent and a Linux egin binary shipped
 * in the functions that run it. Next.js traces only what code imports, and the binary's path is built at
 * run time so that tracing doesn't take every platform's. */
async function onWorkflow<C>(config: C, agent: string, phase: string, context: unknown): Promise<C> {
  const [{ dirname, join, relative }, { fileURLToPath }] = await Promise.all([import("node:path"), import("node:url")]);
  type WithWorkflow = (config: unknown) => (phase: string, context: unknown) => Promise<C>;
  let withWorkflow: WithWorkflow;
  try {
    // The app's own `workflow`, required from its folder: an import here would also put Workflow's whole
    // build toolchain into the route handler's bundle, since the route imports this module too.
    const { createRequire } = process.getBuiltinModule("node:module");
    withWorkflow = (createRequire(join(process.cwd(), "package.json"))("workflow/next") as { withWorkflow: WithWorkflow }).withWorkflow;
  } catch {
    throw new Error("egin: on Vercel, egin runs each session as a Vercel Workflow run. Add the Workflow SDK (npm i workflow), or set EGIN_URL to an egin server.");
  }
  const at = (p: string) => relative(process.cwd(), p) || ".";
  // Joined, not `new URL("../bin/...", import.meta.url)`: a bundler takes that for an asset of the route and
  // parses the binary. ponytail: x64 only, the default architecture of Vercel functions; arm64 sets EGIN_BIN.
  const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "linux-x64", "egin");
  const files = [`${at(agentDir(agent))}/**`, at(bin)];
  const c = config as Config;
  const includes = { ...c.outputFileTracingIncludes };
  // The functions that run steps, and the route handler, which runs one for GET /agent.
  for (const route of ["/.well-known/workflow/**", "/egin/**", "/**/egin/**"]) includes[route] = [...(includes[route] ?? []), ...files];
  const webpack = c.webpack;
  const merged: Config = {
    ...c,
    // Its own name: Next.js writes `env` values into the code in place of `process.env.X`, assignments too,
    // and withEgin assigns EGIN_AGENT_DIR.
    env: { ...c.env, EGIN_WORKFLOW_AGENT: agent },
    outputFileTracingIncludes: includes,
    turbopack: { ...c.turbopack, resolveAlias: { ...c.turbopack?.resolveAlias, "egin-ts/next": "egin-ts/next/workflow" } },
    webpack: (wc, ctx) => {
      wc.resolve.alias["egin-ts/next$"] = "egin-ts/next/workflow";
      return webpack ? webpack(wc, ctx) : wc;
    },
  };
  return withWorkflow(merged)(phase, context);
}

/** The agent folder: `dir` itself, or its agent/ when that is where agent.toml is, as egin looks for it. */
export function agentDir(dir: string) {
  const { existsSync } = process.getBuiltinModule("node:fs");
  const { join, resolve } = process.getBuiltinModule("node:path");
  const full = resolve(process.cwd(), dir);
  return !existsSync(join(full, "agent.toml")) && existsSync(join(full, "agent", "agent.toml")) ? join(full, "agent") : full;
}

async function healthy() {
  try {
    return (await fetch(`${LOCAL}/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

let starting: Promise<void> | null = null;

/** Starts `egin serve` on 127.0.0.1:8787 unless one is already answering there, and waits until it answers.
 * Concurrent callers share one start. */
function ensureServer(agent: string): Promise<void> {
  starting ??= start(agent).finally(() => (starting = null));
  return starting;
}

async function start(agent: string) {
  if (await healthy()) return;
  const [{ spawn }, { resolve }, { fileURLToPath }] = await Promise.all([import("node:child_process"), import("node:path"), import("node:url")]);
  // EGIN_BIN points at a binary built or installed some other way; otherwise this package's launcher.
  const [command, ...prefix] = process.env.EGIN_BIN ? [process.env.EGIN_BIN] : [process.execPath, fileURLToPath(new URL("../bin/egin.js", import.meta.url))];
  const child = spawn(command, [...prefix, "serve", resolve(process.cwd(), agent), "--port", "8787"], { stdio: "inherit" });
  // Killed outright, so a restarted `next dev` never finds the old server still answering. egin resumes
  // interrupted sessions from its store, so nothing is lost.
  process.once("exit", () => child.kill("SIGKILL"));
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    if (await healthy()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  // Another Next.js process may have started it first, in which case this one exited on the busy port.
  if (!(await healthy())) throw new Error("egin serve did not start; see its output above");
}
