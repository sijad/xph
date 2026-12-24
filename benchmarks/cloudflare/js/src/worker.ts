// Written by `npx xph-cloudflare build`: the router of the compiled components.
import { handle } from '../dist/server/router.js';

export default { fetch: (request: Request) => handle(request) };
