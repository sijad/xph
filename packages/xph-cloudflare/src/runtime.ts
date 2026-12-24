/**
 * The Worker side of the router: what the generated `worker.js` runs. It uses no Node.js APIs.
 * Path handling follows Astro's server: decode, redirect duplicate trailing slashes, then try
 * the routes in order, with `/404` and `/500` going to their pages first.
 */

import { scope } from './scope.js';

/** What a compiled xph component module exports, as far as the router needs it. */
interface Component {
	id: string;
	render(props?: Record<string, unknown>): Promise<string>;
}
interface Renderer {
	render(component: Component, props?: Record<string, unknown>): Promise<string>;
	styles(): string;
	scripts(): string;
}

/**
 * What middleware hands to the routes after it. Declare its fields in `src/env.d.ts`, with
 * `declare module 'xph-cloudflare/runtime' { interface Locals { … } }`.
 */
export interface Locals {}

/** The request being answered. Endpoints and middleware receive it; server blocks call `context()`. */
export interface Context {
	/** The request as it was sent. Check paths with `path` or `route`: its own URL may be encoded. */
	readonly request: Request;
	/** The path that routes are matched with, decoded: `/%61dmin` is `/admin`. */
	readonly path: string;
	/**
	 * The request's URL, with the path that routes are matched with. As in any URL, characters such
	 * as `é` and spaces are encoded in its `pathname`; `path` has them decoded.
	 */
	readonly url: URL;
	/** The route that matched, such as `/blog/[slug]`; undefined when none did. */
	readonly route: string | undefined;
	/** The route's parameters; a rest parameter that matched no segments is undefined. */
	readonly params: Record<string, string | undefined>;
	readonly locals: Locals;
	/**
	 * The status and headers of the page being rendered, which middleware can set before `next()`.
	 * Endpoints return their own `Response`.
	 */
	readonly response: { status?: number; readonly headers: Headers };
	/** The value of a cookie the request sent. */
	cookie(name: string): string | undefined;
}

/** An endpoint's handler of one method: `export const GET: APIRoute = ({ url }) => …`. */
export type APIRoute = (context: Context) => Response | Promise<Response>;

/**
 * What `src/middleware.ts` exports as `onRequest`. `next()` answers the request with its route, or
 * with the 404 or 500 page.
 */
export type MiddlewareHandler = (
	context: Context,
	next: () => Promise<Response>,
) => Response | Promise<Response>;

/** A route, as the build writes it into `worker.js`. */
export interface RouteEntry {
	route: string;
	pattern: RegExp;
	params: [name: string, rest: boolean][];
	status: number;
	/** The compiled component of a page. */
	page?: Component;
	/** The module of an endpoint, whose exports handle the methods they are named after. */
	endpoint?: Record<string, unknown>;
}

export interface Router {
	routes: RouteEntry[];
	middleware?: MiddlewareHandler;
	/** Creates the renderer of one response, from the build's `xph.js`. */
	renderer: () => Renderer;
}

const NOT_FOUND = Symbol.for('xph-cloudflare.notFound');

/**
 * Throw this from a server block to answer with the 404 page, such as when a post does not
 * exist: `throw notFound()`.
 */
export function notFound(): Error {
	return Object.assign(new Error('Not found'), { [NOT_FOUND]: true });
}

/**
 * A redirect to a path or URL. Return it from an endpoint or middleware, or throw it, which also
 * works in server blocks: `throw redirect('/login')`.
 */
export function redirect(
	location: string | URL,
	status: 300 | 301 | 302 | 303 | 304 | 307 | 308 = 302,
): Response {
	return new Response(null, { status, headers: { location: String(location) } });
}

/** The first of an error and its causes that `matches`: xph wraps what a server block throws. */
function thrown<T>(error: unknown, matches: (e: object) => T | undefined): T | undefined {
	for (let e = error, depth = 0; e && typeof e === 'object' && depth < 20; depth++) {
		const match = matches(e);
		if (match) return match;
		e = (e as { cause?: unknown }).cause;
	}
}

const MAX_DECODES = 10;

/**
 * The path, decoded with `decodeURI` until it stops changing, as Astro does. Undefined when it
 * isn't valid percent-encoded UTF-8 or is encoded too many times: the request gets a 400.
 */
export function decodePathname(pathname: string): string | undefined {
	let decoded: string;
	try {
		decoded = decodeURI(pathname);
	} catch {
		return undefined;
	}
	for (let i = 0; decoded !== pathname; i++) {
		if (i >= MAX_DECODES) return undefined;
		pathname = decoded;
		try {
			decoded = decodeURI(pathname);
		} catch {
			break;
		}
	}
	return decoded;
}

/**
 * The path that routes are matched with, which middleware sees too, so that no other spelling of
 * a path gets past its checks. Undefined, for a 400, when it can't be decoded, or when decoding
 * reveals `..` segments, which a URL would resolve to another path.
 */
export function routePath(pathname: string): string | undefined {
	const path = decodePathname(pathname)?.replaceAll('\\', '/');
	return path === undefined || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path) ? undefined : path;
}

/** Where to redirect a path that ends in more than one slash, as Astro does. */
export function trailingSlashRedirect(pathname: string): string | undefined {
	if (pathname === '/' || (/^[/\\]{2}/.test(pathname) && !/^\/+$/.test(pathname))) return undefined;
	const collapsed = pathname.replace(/\/\/+$/, '/') || '/';
	return collapsed === pathname ? undefined : collapsed;
}

export interface Match {
	entry: RouteEntry;
	params: Record<string, string | undefined>;
}

/** The first route that matches a decoded path, with its parameters. */
export function matchRoute(routes: RouteEntry[], pathname: string): Match | undefined {
	const special = /^\/(404|500)\/?$/.exec(pathname);
	const candidates = special
		? [routes.find((entry) => entry.route === '/' + special[1]), ...routes]
		: routes;
	for (const entry of candidates) {
		const match = entry?.pattern.exec(pathname);
		if (!entry || !match) continue;
		const params: Record<string, string | undefined> = {};
		entry.params.forEach(([name, rest], i) => {
			params[name] = rest ? match[i + 1] || undefined : match[i + 1];
		});
		return { entry, params };
	}
}

const HTML_HEADERS = { 'content-type': 'text/html; charset=utf-8' };

/**
 * The response's HTML: a page that renders a whole `<html>` document gets the styles before
 * `</head>` and the scripts before `</body>`; any other page is put in a minimal document.
 */
export function documentOf(html: string, styles: string, scripts: string): string {
	if (!/<html[\s>]/i.test(html))
		return `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n${styles}\n</head>\n<body>\n${html}\n${scripts}\n</body>\n</html>\n`;
	const head = html.search(/<\/head\s*>/i);
	if (head >= 0) html = html.slice(0, head) + styles + html.slice(head);
	else if (/<body[\s>]/i.test(html))
		html = html.replace(/<body[\s>]/i, (body) => `<head>${styles}</head>${body}`);
	else html = html.replace(/<html(?=[\s>])[^>]*>?/i, (tag) => `${tag}<head>${styles}</head>`);
	const body = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
	html = body >= 0 ? html.slice(0, body) + scripts + html.slice(body) : html + scripts;
	return /^\s*<!doctype/i.test(html) ? html : '<!DOCTYPE html>\n' + html;
}

/** The value of a cookie in a `Cookie` header, decoded when it is valid percent-encoding. */
export function cookieOf(header: string | null, name: string): string | undefined {
	for (const pair of header?.split(';') ?? []) {
		const at = pair.indexOf('=');
		if (at < 0 || pair.slice(0, at).trim() !== name) continue;
		const value = pair
			.slice(at + 1)
			.trim()
			.replace(/^"(.*)"$/, '$1');
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	}
}

class RequestContext implements Context {
	readonly locals: Locals = {};
	response = new PageResponse();

	constructor(
		readonly request: Request,
		readonly path: string,
		readonly url: URL,
		readonly route: string | undefined,
		readonly params: Record<string, string | undefined>,
	) {}

	/** An arrow function, so that `({ cookie }) => …` works. */
	readonly cookie = (name: string) => cookieOf(this.request.headers.get('cookie'), name);
}

class PageResponse {
	status?: number;
	private changed?: Headers;

	/** What a page starts with: the headers set before it, and the status unless it is an error page. */
	copy(status: number): PageResponse {
		const copy = new PageResponse();
		if (status === 200) copy.status = this.status;
		if (this.changed) copy.changed = new Headers(this.changed);
		return copy;
	}
	get headers(): Headers {
		return (this.changed ??= new Headers(HTML_HEADERS));
	}
	/** The response's headers, without creating them for a page that sets none. */
	get init(): HeadersInit {
		return this.changed ?? HTML_HEADERS;
	}
}

/** Statuses whose responses can't have a body. */
const NO_BODY = [204, 205, 304];

async function render(
	router: Router,
	context: RequestContext,
	page: Component,
	props: Record<string, unknown>,
	status: number,
): Promise<Response> {
	// The page changes a copy, so that an error page starts without what the page that failed had
	// set, but with what middleware did.
	const before = context.response;
	const init = (context.response = before.copy(status));
	try {
		const response = router.renderer();
		const html = documentOf(
			await response.render(page, props),
			response.styles(),
			response.scripts(),
		);
		status = init.status ?? status;
		return new Response(NO_BODY.includes(status) ? null : html, { status, headers: init.init });
	} finally {
		context.response = before;
	}
}

/** What the 500 page can show. Other errors than xph's own may have details in their message. */
function message(error: unknown): string {
	return hasDetails(error) ? error.message : 'Internal server error';
}

const hasDetails = (error: unknown): error is Error & { details(): string } =>
	error instanceof Error && typeof (error as { details?: unknown }).details === 'function';

function log(error: unknown) {
	console.error(hasDetails(error) ? error.details() : error);
}

const plain = (text: string, status: number, headers?: Record<string, string>) =>
	new Response(text, {
		status,
		headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
	});

async function errorPage(
	router: Router,
	context: RequestContext,
	status: 404 | 500,
	error?: unknown,
): Promise<Response> {
	const page = router.routes.find((item) => item.route === '/' + status)?.page;
	const fallback = () => plain(status === 404 ? 'Not found' : 'Internal server error', status);
	if (!page) return fallback();
	try {
		const props = status === 500 ? { error: message(error) } : {};
		return await render(router, context, page, props, status);
	} catch (e) {
		const response = thrown(e, asResponse);
		if (response) return response;
		log(e);
		return fallback();
	}
}

const asResponse = (e: object) => (e instanceof Response ? e : undefined);

/** The response of `answer`, or of what it throws: a `Response`, `notFound()` or a failure. */
async function settle(
	router: Router,
	context: RequestContext,
	answer: () => Response | Promise<Response>,
): Promise<Response> {
	try {
		const response = await answer();
		if (!(response instanceof Response))
			throw new Error(`${context.path} was not answered with a Response.`);
		return response;
	} catch (error) {
		const response = thrown(error, asResponse);
		if (response) return response;
		if (thrown(error, (e) => (e as Record<symbol, unknown>)[NOT_FOUND]))
			return errorPage(router, context, 404);
		log(error);
		return errorPage(router, context, 500, error);
	}
}

/** The methods an endpoint can export; `ALL` handles those it doesn't. */
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const methodNotAllowed = (allow: string[]) =>
	plain('Method not allowed', 405, { allow: allow.join(', ') });

function answer(
	router: Router,
	context: RequestContext,
	match: Match | undefined,
): Response | Promise<Response> {
	if (!match) throw notFound();
	const { entry, params } = match;
	const { method } = context.request;
	if (entry.page) {
		if (entry.status === 200 && method !== 'GET' && method !== 'HEAD')
			return methodNotAllowed(['GET', 'HEAD']);
		const props = entry.status === 500 ? { ...params, error: undefined } : params;
		return render(router, context, entry.page, props, entry.status);
	}
	const handlers = entry.endpoint as Record<string, APIRoute | undefined>;
	const handler =
		(METHODS.includes(method) ? handlers[method] : undefined) ??
		handlers.ALL ??
		(method === 'HEAD' ? handlers.GET : undefined);
	if (handler) return handler(context);
	return methodNotAllowed(
		METHODS.filter((name) => handlers[name] || (name === 'HEAD' && handlers.GET)),
	);
}

/** Content types a page of another site can send without the browser asking first (CORS). */
const FORM_TYPES =
	/^\s*(?:application\/x-www-form-urlencoded|multipart\/form-data|text\/plain|text\/ping)\s*(?:;|$)/i;

/**
 * Whether a page of another site sent the request, with the visitor's cookies, as Astro checks
 * it. Requests that aren't from browsers have neither header.
 */
export function isCrossSite(request: Request, origin: string): boolean {
	const { method, headers } = request;
	if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
	const type = headers.get('content-type');
	if (type && !FORM_TYPES.test(type)) return false;
	const site = headers.get('sec-fetch-site');
	if (site) return site !== 'same-origin' && site !== 'none';
	const sender = headers.get('origin');
	return !!sender && sender !== origin;
}

/** The response, with headers that middleware can change: those of `fetch()` are immutable. */
function mutable(response: Response): Response {
	try {
		response.headers.delete('x-xph-mutable');
		return response;
	} catch {
		return new Response(response.body, response);
	}
}

/** Answers a request with the page or endpoint its path routes to, through the middleware. */
export async function handle(router: Router, request: Request): Promise<Response> {
	const url = new URL(request.url);
	const location = trailingSlashRedirect(url.pathname);
	if (location !== undefined)
		return redirect(location + url.search, request.method === 'GET' ? 301 : 308);
	const pathname = routePath(url.pathname);
	if (pathname === undefined) return new Response(null, { status: 400 });
	const match = matchRoute(router.routes, pathname);
	if (match?.entry.endpoint?.checkOrigin !== false && isCrossSite(request, url.origin))
		return plain(`Cross-site ${request.method} form submissions are forbidden`, 403);
	// Setting a path removes these characters, which would hide them from middleware.
	url.pathname = pathname.replace(/[\t\n\r]/g, encodeURIComponent);
	const context = new RequestContext(
		request,
		pathname,
		url,
		match?.entry.route,
		match?.params ?? {},
	);
	const { middleware } = router;
	const next = async () => {
		const response = await settle(router, context, () => answer(router, context, match));
		return middleware ? mutable(response) : response;
	};
	return scope.run(context, () =>
		middleware ? settle(router, context, () => middleware(context, next)) : next(),
	);
}

/** The methods that a class instance inherits, which spreading it leaves out, bound to it. */
function inherited(instance: object): Record<string, unknown> {
	const methods: Record<string, unknown> = {};
	let proto = Object.getPrototypeOf(instance);
	for (; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
		for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(proto)))
			if (name !== 'constructor' && typeof value === 'function')
				methods[name] ??= value.bind(instance);
	return methods;
}

/**
 * The Worker: `export default createWorker({ routes, renderer })`. `handlers` are its other ones,
 * such as `scheduled` and `queue`.
 */
export function createWorker<Handlers extends object = {}>(router: Router, handlers?: Handlers) {
	return {
		...(handlers && inherited(handlers)),
		...handlers,
		fetch: (request: Request) => handle(router, request),
	} as Handlers & { fetch(request: Request): Promise<Response> };
}
