import type { APIRoute } from 'xph-cloudflare/runtime';

export const ALL: APIRoute = ({ params, request }) =>
	new Response(`${request.method} ${params.name}`);
