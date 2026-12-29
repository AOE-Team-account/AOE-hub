import { WorkerEntrypoint } from "cloudflare:workers";
import { handle, readR2Whole } from "./core.mjs";

// R2 is read through a binding, which plain fetch() caching cannot see. This inner
// entrypoint sits behind Workers Cache (tiered by default). The outside world cannot
// reach it, and its address never carries a pass.
export class CachedR2 extends WorkerEntrypoint {
  async fetch(request) {
    const [, tier, ...rest] = new URL(request.url).pathname.split("/");
    return readR2Whole(this.env, decodeURIComponent(rest.join("/")), tier);
  }
}

// The front door. Caching is OFF here in wrangler.toml, so every request's pass is checked.
export default {
  fetch(request, env, ctx) {
    return handle(request, env, { cachedR2: env.R2_CACHE === "on" ? ctx.exports?.CachedR2 : undefined });
  },
};
