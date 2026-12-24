import type { APIRoute } from 'xph-cloudflare/runtime';

export const checkOrigin = false;
export const POST: APIRoute = () => new Response('called back');
