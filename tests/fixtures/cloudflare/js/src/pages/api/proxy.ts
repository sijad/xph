import type { APIRoute } from 'xph-cloudflare/runtime';

/** A response whose headers are immutable. */
export const GET: APIRoute = ({ url }) => fetch(new URL('/favicon.svg', url));
