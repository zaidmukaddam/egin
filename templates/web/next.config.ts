import type { NextConfig } from "next"
import { withEgin } from "egin-ts/next"

const nextConfig: NextConfig = {}

// `next dev` and `next start` also run `egin serve` for the agent in agent/. On Vercel, each chat
// runs as a Vercel Workflow run instead, so deploying needs only your model provider's key.
export default withEgin(nextConfig)
