// The Worker: every request goes to the page or endpoint its path routes to (src/pages).

// Written by `npx xph-cloudflare build`: the router of the compiled components.
import { handle } from "../dist/server/router.js";

export default {
  fetch: (request) => handle(request),
} satisfies ExportedHandler<Env>;
