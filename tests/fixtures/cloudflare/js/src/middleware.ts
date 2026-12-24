import { notFound, redirect, type MiddlewareHandler } from 'xph-cloudflare/runtime';

export const onRequest: MiddlewareHandler = async (context, next) => {
	if (context.url.pathname === '/private') return redirect('/login');
	if (context.url.pathname === '/hidden') throw notFound();
	if (context.url.pathname === '/broken') throw new Error('secret');
	context.locals.user = context.cookie('user');
	const response = await next();
	response.headers.set('x-middleware', String(response.status));
	return response;
};
