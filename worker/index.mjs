// Unboxed's release proxy as a Cloudflare Worker (see release-proxy.mjs for
// what it forwards). Deploy with `npx wrangler deploy` from this folder; its
// URL then goes in RELEASES_DEPLOYED in public/unboxed/app.js.
//
//   ALLOW_ORIGINS  comma-separated page origins allowed to read responses
//                  (wrangler.toml), or "*"
//   MAX_MB         the largest asset it forwards

import { handleRelease } from "./release-proxy.mjs";

export default {
  fetch(request, env) {
    const allowOrigins = (env.ALLOW_ORIGINS ?? "*").split(",").map((s) => s.trim()).filter(Boolean);
    return handleRelease(request, { allowOrigins, maxBytes: (+env.MAX_MB || 200) << 20 });
  },
};
