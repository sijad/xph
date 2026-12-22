/**
 * The Worker side of the router: what the generated `worker.js` runs. It uses no Node.js APIs.
 * Path handling follows Astro's server: decode, redirect duplicate trailing slashes, then try
 * the routes in order, with `/404` and `/500` going to their pages first.
 */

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

/** A route, as the build writes it into `worker.js`. */
export interface RouteEntry {
	route: string;
	pattern: RegExp;
	params: [name: string, rest: boolean][];
	status: number;
	page: Component;
}

export interface Router {
	routes: RouteEntry[];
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

function isNotFound(error: unknown): boolean {
	for (let e = error, depth = 0; e && typeof e === 'object' && depth < 20; depth++) {
		if ((e as Record<symbol, unknown>)[NOT_FOUND]) return true;
		e = (e as { cause?: unknown }).cause;
	}
	return false;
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

async function render(
	router: Router,
	entry: RouteEntry,
	props: Record<string, unknown>,
	status: number,
): Promise<Response> {
	const response = router.renderer();
	const html = await response.render(entry.page, props);
	return new Response(documentOf(html, response.styles(), response.scripts()), {
		status,
		headers: HTML_HEADERS,
	});
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function log(error: unknown) {
	const details = (error as { details?: () => string } | null)?.details;
	console.error(typeof details === 'function' ? details.call(error) : error);
}

async function errorPage(router: Router, status: 404 | 500, error?: unknown): Promise<Response> {
	const entry = router.routes.find((item) => item.route === '/' + status);
	const fallback = () =>
		new Response(status === 404 ? 'Not found' : 'Internal server error', {
			status,
			headers: { 'content-type': 'text/plain; charset=utf-8' },
		});
	if (!entry) return fallback();
	try {
		return await render(router, entry, status === 500 ? { error: message(error) } : {}, status);
	} catch (e) {
		log(e);
		return fallback();
	}
}

/** Answers a request with the page its path routes to. */
export async function handle(router: Router, request: Request): Promise<Response> {
	const url = new URL(request.url);
	const redirect = trailingSlashRedirect(url.pathname);
	if (redirect !== undefined)
		return new Response(null, {
			status: request.method === 'GET' ? 301 : 308,
			headers: { location: redirect + url.search },
		});
	const pathname = decodePathname(url.pathname);
	if (pathname === undefined) return new Response(null, { status: 400 });
	const match = matchRoute(router.routes, pathname);
	if (!match) return errorPage(router, 404);
	try {
		const { entry, params } = match;
		const props = entry.status === 500 ? { ...params, error: undefined } : params;
		return await render(router, entry, props, entry.status);
	} catch (error) {
		if (isNotFound(error)) return errorPage(router, 404);
		log(error);
		return errorPage(router, 500, error);
	}
}

/** The Worker: `export default createWorker({ routes, renderer })`. */
export function createWorker(router: Router) {
	return { fetch: (request: Request) => handle(router, request) };
}
