// The browser calls /egin/* here; this forwards to `egin serve` (EGIN_URL) and adds EGIN_TOKEN on the way.
// On Vercel, withEgin points it at Vercel Workflow runs instead.
export { GET, POST, DELETE } from "egin-ts/next";
