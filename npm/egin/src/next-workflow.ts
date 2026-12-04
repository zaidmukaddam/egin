// What `egin-ts/next` is in a build that runs sessions as Workflow runs: withEgin points the app's
// imports of "egin-ts/next" here (see `onWorkflow` in ./next.ts), so the route handler written for
// `egin serve`, `export { GET, POST, DELETE } from "egin-ts/next"`, answers from Workflow runs unchanged.
// It is its own module so that an app that never runs this way needs no `workflow` package.
import { createWorkflowApi } from "./workflow/index.js";
import { eginSession } from "./workflow/session.js";
import { agentDir, type HandlerOptions } from "./next.js";

export { withEgin, type HandlerOptions, type WithEginOptions } from "./next.js";

/** egin's API for the agent withEgin named, answered from Workflow runs. Deleting a session isn't
 * supported this way and answers 404. */
export function createHandler(options: HandlerOptions = {}): (request: Request) => Promise<Response> {
  let api: ((request: Request) => Promise<Response>) | undefined;
  return (request) => {
    api ??= createWorkflowApi({ session: eginSession, agent: { dir: agentDir(process.env.EGIN_WORKFLOW_AGENT ?? ".") }, ...options });
    return api(request);
  };
}

const handler = createHandler();
export { handler as GET, handler as POST, handler as DELETE };
