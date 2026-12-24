import { notFound, redirect, type MiddlewareHandler } from 'xph-cloudflare/runtime';

export const onRequest: MiddlewareHandler = async (context, next) => {
	context.response.headers.set('x-before', 'yes');
	context.response.headers.append('set-cookie', 'before=1');
	if (context.path.startsWith('/réservé')) return new Response('blocked', { status: 403 });
	if (context.url.pathname === '/private') return redirect('/login');
	if (context.url.pathname === '/hidden') throw notFound();
	if (context.url.pathname.startsWith('/admin')) return new Response('blocked', { status: 403 });
	if (context.route === '/users/[name]' && !context.cookie('user'))
		return new Response('sign in', { status: 401 });
	if (context.url.pathname === '/broken') throw new Error('secret');
	context.locals.user = context.cookie('user');
	const response = await next();
	response.headers.append('set-cookie', 'seen=1');
	response.headers.set('x-middleware', String(response.status));
	return response;
};
