import { waitUntil } from 'cloudflare:workers';
import { context } from 'xph-cloudflare/context';
import type { APIRoute } from 'xph-cloudflare/runtime';

const done: string[] = [];

export const GET: APIRoute = () => Response.json(done);

export const POST: APIRoute = () => {
	waitUntil(
		(async () => {
			await new Promise((resolve) => setTimeout(resolve, 300));
			done.push(context().url.searchParams.get('q')!);
		})(),
	);
	return new Response(null, { status: 202 });
};
