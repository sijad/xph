import { notFound, type APIRoute } from 'xph-cloudflare/runtime';

export const GET: APIRoute = ({ url, locals, request, cookie }) => {
	if (url.searchParams.has('missing')) throw notFound();
	return Response.json({
		q: url.searchParams.get('q'),
		user: locals.user,
		cookie: cookie('a'),
		header: request.headers.get('x-test'),
	});
};

export const POST: APIRoute = async ({ request }) =>
	new Response(await request.text(), { status: 201 });
