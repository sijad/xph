import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { rustModuleName, type Diagnostic } from 'xph';
import { error, pathIn, type Backend, type Project } from './project.js';
import { literalOf, type Route } from './routes.js';

/** The steps of a route's pattern, as the Rust matcher walks them. See `patternOf`. */
function tokens(route: Route): string[] {
	const out: string[] = [];
	const literal = (text: string) => out.push(`Tok::Lit(${JSON.stringify(literalOf(text))})`);
	for (const segment of route.segments) {
		if (segment.length === 1 && segment[0].spread) {
			out.push('Tok::OptRest');
			continue;
		}
		literal('/');
		for (const part of segment)
			if (part.spread) out.push('Tok::Spread');
			else if (part.dynamic) out.push('Tok::Param');
			else literal(part.content);
	}
	if (!route.segments.length) literal('/');
	else if (route.trailingSlash) out.push('Tok::OptSlash');
	// Merge adjacent literals, which the generated code then compares at once.
	return out.reduce<string[]>((merged, token) => {
		const last = merged.at(-1);
		if (last?.startsWith('Tok::Lit(') && token.startsWith('Tok::Lit('))
			merged[merged.length - 1] =
				`Tok::Lit(${JSON.stringify(JSON.parse(last.slice(9, -1)) + JSON.parse(token.slice(9, -1)))})`;
		else merged.push(token);
		return merged;
	}, []);
}

/** The matching part of the router, without the Worker: decoding, matching and the document. */
export function rustMatcher(routes: Route[]): string {
	const table = routes
		.map(
			(route) =>
				`    Route { route: ${JSON.stringify(route.route)}, tokens: &[${tokens(route).join(', ')}], params: &[${route.params.map((p) => JSON.stringify(p.name)).join(', ')}], rest: &[${route.params.map((p) => p.rest).join(', ')}], status: ${route.status} },`,
		)
		.join('\n');
	return `pub(crate) static ROUTES: &[Route] = &[
${table}
];
${MATCHER}`;
}

/** The methods an endpoint can handle, by the function that does; `all` handles any other. */
const METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'];

/** Comments, strings and characters, whose text is not code. Block comments nest: see `topLevel`. */
const NOT_CODE =
	/\/\/[^\n]*|\b[bc]?r(#*)"[^]*?"\1|"(?:[^"\\]|\\[^])*"|'(?:[^'\\\n]|\\(?:u\{[^}]*\}|x..|.))'/uy;

/** The code at the top level of a Rust file: without comments, literals and what is in braces. */
function topLevel(source: string): string {
	let code = '';
	let depth = 0;
	for (let i = 0; i < source.length;) {
		if (source.startsWith('/*', i)) {
			let comments = 0;
			do {
				if (source.startsWith('/*', i)) comments++;
				else if (source.startsWith('*/', i)) comments--;
				else {
					i++;
					continue;
				}
				i += 2;
			} while (comments && i < source.length);
			code += ' ';
			continue;
		}
		NOT_CODE.lastIndex = i;
		const skipped = NOT_CODE.exec(source);
		if (skipped) {
			i += skipped[0].length;
			code += ' ';
			continue;
		}
		const char = source[i++];
		// The braces of `use a::{b, c};` have names; any others have a body.
		if (char === '{' && (depth || !/(?:::|\buse)\s*$/.test(code))) depth++;
		if (!depth) code += char;
		if (char === '}' && depth && !--depth) code += '{}';
	}
	return code;
}

/** `pub`, or a visibility that the router, the parent of these modules, can use. */
const PUB = String.raw`\bpub(?:\s*\(\s*(?:crate|super|in\s[^)]*)\s*\))?\s+`;

/** Whether an endpoint accepts forms of other sites: `pub const CHECK_ORIGIN: bool = false;`. */
const acceptsCrossSite = (source = '') =>
	new RegExp(PUB + String.raw`const\s+CHECK_ORIGIN\s*:\s*bool\s*=\s*false\s*;`).test(
		topLevel(source),
	);

/**
 * The async functions a file has for the router: its own and those it re-exports. `others` are
 * its public functions that don't seem to be async.
 */
function functionsIn(source: string): { names: Set<string>; others: Set<string>; glob: boolean } {
	const code = topLevel(source);
	const names = new Set<string>();
	const others = new Set<string>();
	for (const [, async, name, signature] of code.matchAll(
		new RegExp(PUB + String.raw`(async\s+)?fn\s+(?:r#)?(\w+)([^{;]*)`, 'g'),
	))
		// Also aliases, such as the `BoxFuture` and `LocalBoxFuture` of the futures crate.
		(async || /->[^]*Future\b/.test(signature) ? names : others).add(name);
	let glob = false;
	for (const [, tree] of code.matchAll(new RegExp(PUB + String.raw`use\b([^;]*);`, 'g')))
		// Each name ends its path: `a::b`, `b as c`, or `*`.
		for (const [, name] of tree.matchAll(/(?:r#)?(\w+|\*)\s*(?=[,}]|$)/g))
			if (name === '*') glob = true;
			else names.add(name);
	return { names, others, glob };
}

const isHandler = (name: string) => name === 'all' || METHODS.includes(name);

/** The handlers of an endpoint: its functions named after methods. */
const handlersIn = (source: string) => new Set([...functionsIn(source).names].filter(isHandler));

/** The arm that answers with an endpoint, whose module is `endpoint_<index>`. */
function endpointArm(handlers: Set<string>, index: number): string {
	const call = (name: string) => `reply(endpoint_${index}::${name}(context.clone()).await)`;
	const arms = METHODS.filter((name) => handlers.has(name)).map(
		(name) => `            "${name.toUpperCase()}" => ${call(name)},`,
	);
	const headByGet = handlers.has('get') && !handlers.has('head');
	if (handlers.has('all')) arms.push(`            _ => ${call('all')},`);
	else {
		if (headByGet) arms.push(`            "HEAD" => ${call('get')},`);
		const allow = METHODS.filter((name) => handlers.has(name) || (name === 'head' && headByGet));
		arms.push(
			`            _ => Ok(method_not_allowed(${JSON.stringify(allow.join(', ').toUpperCase())})?),`,
		);
	}
	return `        ${index} => match method.as_str() {\n${arms.join('\n')}\n        },`;
}

export interface RustRouterOptions {
	/** The name of the views module in the crate root. */
	views: string;
	/** The path from `router.rs` to a source file. */
	path(file: string): string;
	/** The source of each endpoint, by its file. */
	endpoints: ReadonlyMap<string, string>;
	middleware?: string;
}

/**
 * `router.rs`: matches a request to a page or an endpoint, and renders pages with the `worker`
 * crate. Its public part mirrors the JavaScript runtime's: `context()`, `Err(not_found())` and
 * `Err(redirect(…))` are `context()`, `throw notFound()` and `throw redirect(…)`, and `env()` is
 * `env` from "cloudflare:workers".
 */
export function rustRouter(routes: Route[], options: RustRouterOptions): string {
	const { views, path, endpoints, middleware } = options;
	const module = (name: string, file: string) =>
		`#[path = ${JSON.stringify(path(file))}]\npub mod ${name};\n`;
	const modules = [
		...(middleware ? [module('middleware', middleware)] : []),
		...routes.flatMap((route, i) =>
			route.type === 'endpoint' ? [module(`endpoint_${i}`, route.file)] : [],
		),
	].join('');
	const pages = routes
		.map((route, i) => {
			if (route.type !== 'page') return '';
			const module = `crate::${views}::${rustModuleName(route.id)}`;
			return `        ${i} => {
            let props = <${module}::Props as ::xph::FromData>::from_data(params.data())?;
            let mut renderer = ::xph::Renderer::new(&crate::${views}::MANIFEST);
            renderer.prepare(&[${JSON.stringify(route.id)}])?;
            let html = ${module}::render(&props).await?;
            Ok(document(html.into_string(), &renderer.styles(), &renderer.scripts()))
        }\n`;
		})
		.join('');
	const arms = routes
		.map((route, i) =>
			route.type === 'endpoint'
				? endpointArm(handlersIn(endpoints.get(route.file) ?? ''), i) + '\n'
				: '',
		)
		.join('');
	const crossSite = routes.flatMap((route, i) =>
		acceptsCrossSite(endpoints.get(route.file)) ? [i] : [],
	);
	return `// Generated by xph-cloudflare build from the pages directory. Do not edit.
#![allow(dead_code, unused_imports, unused_variables, clippy::all)]

use std::any::{Any, TypeId};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::future::Future;
use std::pin::{Pin, pin};
use std::rc::Rc;
use std::task::Poll;
use worker::{Env, Headers, IntoResponse, Request, Response, Url};

${modules}
thread_local! {
    static ENV: RefCell<Option<Env>> = const { RefCell::new(None) };
    static CONTEXT: RefCell<Option<Context>> = const { RefCell::new(None) };
}

/// The Worker's bindings (KV, D1, secrets), for server blocks, as \`env\` from
/// "cloudflare:workers" is in JavaScript.
pub fn env() -> Env {
    ENV.with(|env| env.borrow().clone()).expect("env() is only available while a request renders")
}

/// The request being answered. Endpoints and middleware receive it too.
pub fn context() -> Context {
    CONTEXT
        .with(|context| context.borrow().clone())
        .expect("context() is only available while a request is answered")
}

mod workers {
    use worker::{js_sys, wasm_bindgen, wasm_bindgen::prelude::*};

    #[wasm_bindgen(module = "cloudflare:workers")]
    extern "C" {
        #[wasm_bindgen(js_name = waitUntil)]
        pub fn wait_until(promise: &js_sys::Promise);
    }
}

/// Lets work continue after the response, as \`waitUntil\` from "cloudflare:workers" does in
/// JavaScript. \`context()\` is still this request's in it.
pub fn wait_until(work: impl Future<Output = ()> + 'static) {
    let context = CONTEXT.with(|context| context.borrow().clone());
    workers::wait_until(&worker::wasm_bindgen_futures::future_to_promise(async move {
        match context {
            Some(context) => Scope { context, future: pin!(work) }.await,
            None => work.await,
        }
        Ok(worker::wasm_bindgen::JsValue::UNDEFINED)
    }));
}

/// What endpoints and middleware return: \`Result\` is \`Result<Response>\`. \`?\` works on any error.
pub type Result<T = Response> = std::result::Result<T, ::xph::ServerError>;

/// The result of a handler, which can have another error type, such as anyhow's, and return a
/// response of the http crate, such as axum's.
fn reply<R: IntoResponse + 'static, E: Into<::xph::ServerError>>(result: std::result::Result<R, E>) -> Result {
    let mut response = Some(result.map_err(Into::into)?);
    // Converting a \`Response\` would lose its \`EncodeBody\`.
    if let Some(response) = (&mut response as &mut dyn Any).downcast_mut::<Option<Response>>() {
        return Ok(response.take().expect("the response was just set"));
    }
    let response = response.expect("the response was just set");
    Ok(Response::from(response.into_raw().map_err(Into::into)?))
}

/// The request being answered. Clones are the same context.
#[derive(Clone)]
pub struct Context(Rc<Inner>);

struct Inner {
    request: Request,
    path: String,
    route: Option<&'static str>,
    params: Params,
    locals: RefCell<HashMap<TypeId, Rc<dyn Any>>>,
    /// The status and headers that the page being rendered has set.
    status: Cell<Option<u16>>,
    headers: RefCell<Option<Headers>>,
    /// The responses of the errors that \`respond\` returned, by the number in their code.
    responses: RefCell<Vec<Option<Response>>>,
}

/// The same JavaScript object, where \`Headers::clone\` copies.
fn same(headers: &Headers) -> Headers {
    Headers(Clone::clone(&headers.0))
}

impl Context {
    fn new(request: Request, path: String, route: Option<&'static str>, params: Params) -> Self {
        Self(Rc::new(Inner {
            request,
            path,
            route,
            params,
            locals: RefCell::default(),
            status: Cell::new(None),
            headers: RefCell::new(None),
            responses: RefCell::default(),
        }))
    }

    /// The path that routes are matched with, decoded: \`/%61dmin\` is \`/admin\`.
    pub fn path(&self) -> &str {
        &self.0.path
    }

    /// The request's URL, with the path that routes are matched with.
    pub fn url(&self) -> Url {
        let mut url = Url::parse(&self.0.request.inner().url()).expect("a request has a valid URL");
        // Setting a path removes these characters.
        url.set_path(&self.0.path.replace('\\t', "%09").replace('\\n', "%0A").replace('\\r', "%0D"));
        url
    }

    /// The route that matched, such as \`/blog/[slug]\`; \`None\` when none did.
    pub fn route(&self) -> Option<&'static str> {
        self.0.route
    }

    /// The request as it was sent. Its body can be read once. Check paths with \`path\` or
    /// \`route\`: the request's own may be encoded.
    pub fn request(&self) -> Request {
        Request::from(Clone::clone(self.0.request.inner()))
    }

    /// A route parameter; \`None\` for a rest parameter that matched no segments.
    pub fn param(&self, name: &str) -> Option<&str> {
        let index = self.0.params.names.iter().position(|item| *item == name)?;
        self.0.params.values[index].as_deref()
    }

    /// The first value of a parameter in the query string.
    pub fn query(&self, name: &str) -> Option<String> {
        query_value(search(&self.0.request.inner().url()), name)
    }

    /// The value of a cookie the request sent.
    pub fn cookie(&self, name: &str) -> Option<String> {
        cookie_value(&self.0.request.headers().get("cookie").ok()??, name)
    }

    /// Hand a value to the routes after this middleware, which \`get\` it by its type.
    pub fn insert<T: 'static>(&self, value: T) {
        self.0.locals.borrow_mut().insert(TypeId::of::<T>(), Rc::new(value));
    }

    /// The value of type \`T\` that middleware inserted.
    pub fn get<T: 'static>(&self) -> Option<Rc<T>> {
        let value = self.0.locals.borrow().get(&TypeId::of::<T>()).cloned();
        value.and_then(|value| value.downcast().ok())
    }

    /// Set the status of the page being rendered. Endpoints return their own \`Response\`.
    pub fn set_status(&self, status: u16) {
        self.0.status.set(Some(status));
    }

    /// The headers of the page being rendered, to change. Middleware can set them before
    /// \`next.run()\`.
    pub fn response_headers(&self) -> Headers {
        let mut headers = self.0.headers.borrow_mut();
        same(headers.get_or_insert_with(|| {
            Headers::from_iter([("content-type", "text/html; charset=utf-8")])
        }))
    }
}

/// Return \`Err(not_found())\` from a server block, an endpoint or middleware to answer with the
/// 404 page.
pub fn not_found() -> ::xph::ServerError {
    Box::new(::xph::Error::new("Not found").with_code(NOT_FOUND))
}

/// Return \`Err(redirect("/login", 302))\` to redirect to a path or URL.
pub fn redirect(location: &str, status: u16) -> ::xph::ServerError {
    match redirect_to(location, status) {
        Ok(response) => respond(response),
        Err(error) => Box::new(error),
    }
}

/// Return \`Err(respond(response))\` from a server block to answer with \`response\` instead of the
/// page.
pub fn respond(response: Response) -> ::xph::ServerError {
    let context = context();
    let mut responses = context.0.responses.borrow_mut();
    responses.push(Some(response));
    Box::new(::xph::Error::new("Answered with a response").with_code(response_code(responses.len() - 1)))
}

const NOT_FOUND: &str = "not_found";

/// The code of the error for a request's response \`index\`. Codes are static, so each is leaked
/// once and used by every request.
fn response_code(index: usize) -> &'static str {
    thread_local! {
        static CODES: RefCell<Vec<&'static str>> = const { RefCell::new(Vec::new()) };
    }
    CODES.with_borrow_mut(|codes| {
        while codes.len() <= index {
            codes.push(format!("response:{}", codes.len()).leak());
        }
        codes[index]
    })
}

/// The endpoints with \`CHECK_ORIGIN\` set to false.
const CROSS_SITE: &[usize] = &[${crossSite.join(', ')}];

/// The rest of the request after middleware.
pub struct Next {
    context: Context,
    route: Option<usize>,
}

impl Next {
    /// Answer the request with its route, or with the 404 or 500 page.
    pub async fn run(self) -> Response {
        let result = answer(self.route, &self.context).await;
        let response = settle(result, &self.context).await;
        // Those of \`Fetch\` are immutable, but middleware can change these.
        if response.headers().delete("x-xph-mutable").is_ok() {
            return response;
        }
        let headers = response.headers().clone();
        response.with_headers(headers)
    }
}

/// Runs a future with \`context()\` set whenever it is polled, as one Worker answers several
/// requests at the same time.
struct Scope<'a, F> {
    context: Context,
    future: Pin<&'a mut F>,
}

impl<F: Future> Future for Scope<'_, F> {
    type Output = F::Output;

    fn poll(mut self: Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> Poll<F::Output> {
        let outer = CONTEXT.replace(Some(self.context.clone()));
        let result = self.future.as_mut().poll(cx);
        CONTEXT.replace(outer);
        result
    }
}

/// The route parameters, as the page's props.
struct Params {
    names: &'static [&'static str],
    values: Vec<Option<String>>,
}

impl Params {
    fn data(&self) -> ::xph::Data {
        let mut map = ::xph::IndexMap::new();
        for (name, value) in self.names.iter().zip(&self.values) {
            if let Some(value) = value {
                map.insert(name.to_string(), ::xph::Data::Str(value.clone()));
            }
        }
        ::xph::Data::Map(map)
    }
}

/// Renders the page of route \`index\`.
async fn render(index: usize, params: &Params) -> ::xph::Result<String> {
    match index {
${pages}        _ => unreachable!(),
    }
}

/// The response of the page of route \`index\`.
async fn page(index: usize, params: &Params, status: u16, context: &Context) -> Result {
    // The page changes a copy, so that an error page starts without what the page that failed had
    // set, but with what middleware did.
    let before = (context.0.status.get(), context.0.headers.take());
    context.0.status.set(before.0.filter(|_| status == 200));
    context.0.headers.replace(before.1.clone());
    let body = render(index, params).await;
    let set = context.0.status.replace(before.0);
    let headers = context.0.headers.replace(before.1);
    let body = body?;
    let status = set.unwrap_or(status);
    if !(200..=599).contains(&status) {
        return Err(format!("{status} is not a response status").into());
    }
    // Statuses whose responses can't have a body.
    let mut response = match status {
        204 | 205 | 304 => Response::empty()?,
        _ => Response::from_html(body)?,
    };
    if let Some(headers) = headers {
        response = response.with_headers(headers);
    }
    Ok(response.with_status(status))
}

/// Answers with the page or the endpoint of a route.
async fn answer(route: Option<usize>, context: &Context) -> Result {
    let Some(index) = route else {
        return Err(not_found());
    };
    // Not \`Request::method\`, which reads methods it doesn't know as GET.
    let method = context.0.request.inner().method();
    match index {
${arms}        _ => {
            let status = ROUTES[index].status;
            if status == 200 && !matches!(method.as_str(), "GET" | "HEAD") {
                return Ok(method_not_allowed("GET, HEAD")?);
            }
            page(index, &context.0.params, status, context).await
        }
    }
}

fn plain(text: &str, status: u16) -> worker::Result<Response> {
    let mut response = Response::ok(text)?.with_status(status);
    response.headers_mut().set("content-type", "text/plain; charset=utf-8")?;
    Ok(response)
}

fn method_not_allowed(allow: &str) -> worker::Result<Response> {
    let mut response = plain("Method not allowed", 405)?;
    response.headers_mut().set("allow", allow)?;
    Ok(response)
}

fn redirect_to(location: &str, status: u16) -> worker::Result<Response> {
    let mut response = Response::empty()?.with_status(status);
    response.headers_mut().set("location", location)?;
    Ok(response)
}

/// The response an error stands for, from \`respond\`.
fn response_of(error: &::xph::Error, context: &Context) -> Option<Response> {
    let index: usize = error.code()?.strip_prefix("response:")?.parse().ok()?;
    context.0.responses.borrow_mut().get_mut(index)?.take()
}

async fn error_page(status: u16, message: Option<String>, context: &Context) -> Response {
    let route = format!("/{status}");
    if let Some(index) = ROUTES.iter().position(|item| item.route == route) {
        let params = Params {
            names: if message.is_some() { &["error"] } else { &[] },
            values: message.into_iter().map(Some).collect(),
        };
        match page(index, &params, status, context).await {
            Ok(response) => return response,
            Err(error) => {
                let error = ::xph::Error::from_server(error);
                if let Some(response) = response_of(&error, context) {
                    return response;
                }
                worker::console_error!("{}", error.details());
            }
        }
    }
    plain(if status == 404 { "Not found" } else { "Internal server error" }, status)
        .expect("a plain response is valid")
}

/// The response, or what an error is answered with: a response, or the 404 or 500 page.
async fn settle(result: Result, context: &Context) -> Response {
    let error = match result {
        Ok(response) => return response,
        Err(error) => ::xph::Error::from_server(error),
    };
    if let Some(response) = response_of(&error, context) {
        return response;
    }
    if error.code() == Some(NOT_FOUND) {
        return error_page(404, None, context).await;
    }
    // Pages see only the component, as in xph's own errors; the details go to the log.
    worker::console_error!("{}", error.details());
    let message = if error.components().is_empty() { "Internal server error".into() } else { error.to_string() };
    error_page(500, Some(message), context).await
}

/// Answers a request with the page or endpoint its path routes to, through the middleware.
pub async fn handle(request: Request, env: Env) -> worker::Result<Response> {
    ENV.with(|current| *current.borrow_mut() = Some(env));
    // Not \`request.url()\`: parsing it would add the url crate and its Unicode tables to the Worker.
    let pathname = request.path();
    if let Some(location) = trailing_slash_redirect(&pathname) {
        let status = if request.method() == worker::Method::Get { 301 } else { 308 };
        let url = request.inner().url();
        return redirect_to(&format!("{location}{}", search(&url)), status);
    }
    let Some(path) = route_path(&pathname) else {
        return Ok(Response::empty()?.with_status(400));
    };
    let (route, params) = match match_route(&path) {
        Some((index, values)) => (Some(index), Params { names: ROUTES[index].params, values }),
        None => (None, Params { names: &[], values: Vec::new() }),
    };
    if !route.is_some_and(|index| CROSS_SITE.contains(&index)) {
        let (headers, method) = (request.headers(), request.inner().method());
        let header = |name| headers.get(name).ok().flatten();
        let url = request.inner().url();
        if is_cross_site(&method, header("content-type"), header("sec-fetch-site"), header("origin"), origin(&url)) {
            return plain(&format!("Cross-site {method} form submissions are forbidden"), 403);
        }
    }
    let context = Context::new(request, path, route.map(|index| ROUTES[index].route), params);
    let future = pin!(async {
        let next = Next { context: context.clone(), route };
${
	middleware
		? `        let result = reply(middleware::on_request(context.clone(), next).await);
        settle(result, &context).await`
		: '        next.run().await'
}
    });
    Ok(Scope { context: context.clone(), future }.await)
}

${rustMatcher(routes)}`;
}

/** Reports endpoints and middleware without a handler. rustc checks the rest of them. */
async function checkRust({ srcDir, routes, middleware }: Project): Promise<Diagnostic[]> {
	const diagnostics: Diagnostic[] = [];
	const globHint =
		'Name the handlers instead, such as `pub use crate::handlers::{get, post};`: the router is generated without resolving `*`.';
	for (const { type, file } of routes) {
		if (type !== 'endpoint') continue;
		const source = await readFile(file, 'utf8');
		const { names, others, glob } = functionsIn(source);
		const handlers = handlersIn(source);
		// Without any handler, the error below says what to declare.
		if (handlers.size)
			for (const name of others)
				if (isHandler(name) && !names.has(name))
					diagnostics.push({
						...error(
							`${pathIn(srcDir, file)}: \`${name}\` is not async, so it gets no route.`,
							file,
							`Declare it as \`pub async fn ${name}\`, or with a return type that names a \`Future\`. If it is not a handler, rename it or make it private.`,
						),
						severity: 'warning',
					});
		if (!handlers.size)
			diagnostics.push(
				error(
					`${pathIn(srcDir, file)} has no handler.`,
					file,
					glob
						? globHint
						: 'Add a `pub async fn` named after each method it handles, such as get or post, or all. If it is not an endpoint, start its name with _ or move it out of pages.',
				),
			);
		else if (glob)
			diagnostics.push({
				...error(
					`${pathIn(srcDir, file)} re-exports \`*\`, whose handlers get no route.`,
					file,
					globHint,
				),
				severity: 'warning',
			});
	}
	if (middleware && !functionsIn(await readFile(middleware, 'utf8')).names.has('on_request'))
		diagnostics.push(
			error(
				`${pathIn(srcDir, middleware)} has no on_request function.`,
				middleware,
				'Declare it as `pub async fn on_request(context: Context, next: Next) -> Result`.',
			),
		);
	return diagnostics;
}

/** `router.rs` beside outDir, whose `handle` the crate's `fetch` event calls. */
async function writeRouter({ outDir, routes, middleware }: Project) {
	const directory = dirname(outDir);
	const endpoints = new Map<string, string>();
	for (const { type, file } of routes)
		if (type === 'endpoint') endpoints.set(file, await readFile(file, 'utf8'));
	const code = rustRouter(routes, {
		views: basename(outDir),
		path: (file) => relative(directory, file).split(sep).join('/'),
		endpoints,
		middleware,
	});
	const path = join(directory, 'router.rs');
	if ((await readFile(path, 'utf8').catch(() => undefined)) !== code) await writeFile(path, code);
}

export const rust: Backend = {
	endpoints: ['.rs'],
	middleware: ['middleware.rs', join('middleware', 'mod.rs')],
	check: checkRust,
	write: writeRouter,
};

/**
 * The matcher: walks a route's tokens the way JavaScript runs the route's regular expression,
 * so the same paths match with the same parameters. A parameter is \`([^/]+?)\`, a spread
 * \`(.*?)\`, a whole-segment rest parameter \`(?:\\/(.*?))?\` and the end \`\\/?$\`.
 */
const MATCHER = `
#[derive(Clone, Copy)]
pub(crate) enum Tok {
    Lit(&'static str),
    Param,
    Spread,
    OptRest,
    OptSlash,
}

pub(crate) struct Route {
    pub route: &'static str,
    pub tokens: &'static [Tok],
    pub params: &'static [&'static str],
    pub rest: &'static [bool],
    pub status: u16,
}

type Captures = Vec<Option<(usize, usize)>>;

/// What \`.\` matches in a JavaScript regular expression.
fn any(c: char) -> bool {
    !matches!(c, '\\n' | '\\r' | '\\u{2028}' | '\\u{2029}')
}

fn walk(tokens: &[Tok], s: &str, at: usize, captures: &mut Captures) -> bool {
    let Some((first, rest)) = tokens.split_first() else {
        return at == s.len();
    };
    match *first {
        Tok::Lit(text) => s[at..].starts_with(text) && walk(rest, s, at + text.len(), captures),
        Tok::Param => {
            let mut end = at;
            for c in s[at..].chars() {
                if c == '/' {
                    return false;
                }
                end += c.len_utf8();
                captures.push(Some((at, end)));
                if walk(rest, s, end, captures) {
                    return true;
                }
                captures.pop();
            }
            false
        }
        Tok::Spread => lazy(rest, s, at, captures),
        Tok::OptRest => {
            if s[at..].starts_with('/') && lazy(rest, s, at + 1, captures) {
                return true;
            }
            captures.push(None);
            if walk(rest, s, at, captures) {
                return true;
            }
            captures.pop();
            false
        }
        Tok::OptSlash => (s[at..].starts_with('/') && walk(rest, s, at + 1, captures)) || walk(rest, s, at, captures),
    }
}

/// \`(.*?)\` at \`at\`, then the rest.
fn lazy(rest: &[Tok], s: &str, at: usize, captures: &mut Captures) -> bool {
    let mut end = at;
    loop {
        captures.push(Some((at, end)));
        if walk(rest, s, end, captures) {
            return true;
        }
        captures.pop();
        match s[end..].chars().next() {
            Some(c) if any(c) => end += c.len_utf8(),
            _ => return false,
        }
    }
}

/// The first route that matches a decoded path, with its parameters. \`/404\` and \`/500\` go to
/// their pages first.
pub(crate) fn match_route(path: &str) -> Option<(usize, Vec<Option<String>>)> {
    let special = match path {
        "/404" | "/404/" => Some("/404"),
        "/500" | "/500/" => Some("/500"),
        _ => None,
    };
    let first = special.and_then(|route| ROUTES.iter().position(|item| item.route == route));
    for index in first.into_iter().chain(0..ROUTES.len()) {
        let route = &ROUTES[index];
        let mut captures = Captures::new();
        if walk(route.tokens, path, 0, &mut captures) {
            let values = captures
                .iter()
                .zip(route.rest)
                .map(|(capture, rest)| {
                    let value = capture.map(|(start, end)| path[start..end].to_string());
                    if *rest { value.filter(|value| !value.is_empty()) } else { value }
                })
                .collect();
            return Some((index, values));
        }
    }
    None
}

const RESERVED: &[u8] = b";/?:@&=+$,#";

fn hex(bytes: &[u8], at: usize) -> Option<u8> {
    let digits = bytes.get(at + 1..at + 3)?;
    if !digits.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    u8::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
}

/// JavaScript's \`decodeURI\`: \`None\` where it throws.
fn decode_uri(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'%' {
            out.push(bytes[i]);
            i += 1;
            continue;
        }
        let byte = hex(bytes, i)?;
        if byte < 0x80 {
            if RESERVED.contains(&byte) {
                out.extend_from_slice(&bytes[i..i + 3]);
            } else {
                out.push(byte);
            }
            i += 3;
            continue;
        }
        let length = match byte {
            0xC0..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF7 => 4,
            _ => return None,
        };
        let mut sequence = vec![byte];
        let mut next = i + 3;
        for _ in 1..length {
            if bytes.get(next) != Some(&b'%') {
                return None;
            }
            let continuation = hex(bytes, next)?;
            if continuation & 0xC0 != 0x80 {
                return None;
            }
            sequence.push(continuation);
            next += 3;
        }
        out.extend_from_slice(std::str::from_utf8(&sequence).ok()?.as_bytes());
        i = next;
    }
    String::from_utf8(out).ok()
}

/// The path, decoded until it stops changing, as Astro does; \`None\` gets a 400.
pub(crate) fn decode_pathname(path: &str) -> Option<String> {
    let mut path = path.to_string();
    let mut decoded = decode_uri(&path)?;
    let mut iterations = 0;
    while decoded != path {
        if iterations >= 10 {
            return None;
        }
        path = decoded.clone();
        match decode_uri(&path) {
            Some(next) => decoded = next,
            None => break,
        }
        iterations += 1;
    }
    Some(decoded)
}

/// The path that routes are matched with, which middleware sees too, so that no other spelling of
/// a path gets past its checks. \`None\`, for a 400, when it can't be decoded, or when decoding
/// reveals \`..\` segments.
pub(crate) fn route_path(path: &str) -> Option<String> {
    let path = decode_pathname(path)?.replace('\\\\', "/");
    let dots = |segment: &str| matches!(segment.to_ascii_lowercase().replace("%2e", ".").as_str(), "." | "..");
    if path.split('/').any(dots) { None } else { Some(path) }
}

/// The origin of a serialized URL.
pub(crate) fn origin(url: &str) -> &str {
    let host = url.find("://").map_or(0, |at| at + 3);
    let end = url[host..].find(['/', '?', '#']).map_or(url.len(), |at| host + at);
    &url[..end]
}

/// Whether a page of another site sent the request, with the visitor's cookies, as Astro checks
/// it. Requests that aren't from browsers have neither header.
pub(crate) fn is_cross_site(method: &str, content_type: Option<String>, site: Option<String>, sender: Option<String>, origin: &str) -> bool {
    if matches!(method, "GET" | "HEAD" | "OPTIONS") {
        return false;
    }
    // Content types a page of another site can send without the browser asking first (CORS).
    if let Some(content_type) = content_type.filter(|text| !text.is_empty()) {
        let name = content_type.split(';').next().unwrap_or_default().trim().to_ascii_lowercase();
        if !matches!(name.as_str(), "application/x-www-form-urlencoded" | "multipart/form-data" | "text/plain" | "text/ping") {
            return false;
        }
    }
    match site.as_deref() {
        None | Some("") => sender.is_some_and(|sender| !sender.is_empty() && sender != origin),
        Some(site) => !matches!(site, "same-origin" | "none"),
    }
}

/// Where to redirect a path that ends in more than one slash, as Astro does.
pub(crate) fn trailing_slash_redirect(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let slash = |byte: &u8| matches!(byte, b'/' | b'\\\\');
    let internal = bytes.len() >= 2 && slash(&bytes[0]) && slash(&bytes[1]) && !bytes.iter().all(|byte| *byte == b'/');
    if path == "/" || internal {
        return None;
    }
    let trimmed = path.trim_end_matches('/');
    if path.len() - trimmed.len() < 2 {
        return None;
    }
    Some(format!("{trimmed}/"))
}

/// The query of a serialized URL with its \`?\`, empty when there is none.
pub(crate) fn search(url: &str) -> &str {
    let url = url.split_once('#').map_or(url, |(url, _)| url);
    match url.find('?') {
        Some(at) if at + 1 < url.len() => &url[at..],
        _ => "",
    }
}

/// \`text\` with its percent-encoded bytes decoded; malformed ones are kept.
fn percent_decode(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match (bytes[i] == b'%').then(|| hex(bytes, i)).flatten() {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    out
}

/// The first value of \`name\` in a query, as JavaScript's \`URLSearchParams\` reads it.
pub(crate) fn query_value(query: &str, name: &str) -> Option<String> {
    let decode = |text: &str| String::from_utf8_lossy(&percent_decode(&text.replace('+', " "))).into_owned();
    let query = query.strip_prefix('?').unwrap_or(query);
    query.split('&').filter(|pair| !pair.is_empty()).find_map(|pair| {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        (decode(key) == name).then(|| decode(value))
    })
}

/// The value of a cookie in a \`Cookie\` header, decoded when it is valid percent-encoding.
pub(crate) fn cookie_value(header: &str, name: &str) -> Option<String> {
    header.split(';').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        if key.trim() != name {
            return None;
        }
        let value = value.trim();
        let value = value.strip_prefix('"').and_then(|value| value.strip_suffix('"')).unwrap_or(value);
        let bytes = value.as_bytes();
        let valid = (0..bytes.len()).all(|i| bytes[i] != b'%' || hex(bytes, i).is_some());
        let decoded = valid.then(|| String::from_utf8(percent_decode(value)).ok()).flatten();
        Some(decoded.unwrap_or_else(|| value.to_string()))
    })
}

/// Whether \`html\` has the tag \`open\` at \`at\`, in any case, followed by whitespace or \`>\`.
fn tag_at(html: &str, open: &str, at: usize) -> bool {
    let end = at + open.len();
    html.as_bytes().get(at..end).is_some_and(|name| name.eq_ignore_ascii_case(open.as_bytes()))
        && matches!(html[end..].chars().next(), Some(c) if c == '>' || c.is_whitespace())
}

/// The position of the first tag \`open\`, such as \`<html\` or \`</head\`.
fn tag(html: &str, open: &str) -> Option<usize> {
    html.match_indices('<').map(|(at, _)| at).find(|&at| tag_at(html, open, at))
}

/// The position of the last tag \`open\`.
fn last_tag(html: &str, open: &str) -> Option<usize> {
    html.rmatch_indices('<').map(|(at, _)| at).find(|&at| tag_at(html, open, at))
}

/// The response's HTML: a page that renders a whole \`<html>\` document gets the styles before
/// \`</head>\` and the scripts before \`</body>\`; any other page is put in a minimal document.
pub(crate) fn document(mut html: String, styles: &str, scripts: &str) -> String {
    let Some(root) = tag(&html, "<html") else {
        return format!("<!DOCTYPE html>\\n<html>\\n<head>\\n<meta charset=\\"utf-8\\">\\n<meta name=\\"viewport\\" content=\\"width=device-width, initial-scale=1\\">\\n{styles}\\n</head>\\n<body>\\n{html}\\n{scripts}\\n</body>\\n</html>\\n");
    };
    if let Some(at) = tag(&html, "</head") {
        html.insert_str(at, styles);
    } else if let Some(at) = tag(&html, "<body") {
        html.insert_str(at, &format!("<head>{styles}</head>"));
    } else {
        let end = html[root..].find('>').map_or(html.len(), |end| root + end + 1);
        html.insert_str(end, &format!("<head>{styles}</head>"));
    }
    match last_tag(&html, "</body") {
        Some(at) => html.insert_str(at, scripts),
        None => html.push_str(scripts),
    }
    let start = html.trim_start().as_bytes();
    if !start.get(..9).is_some_and(|start| start.eq_ignore_ascii_case(b"<!doctype")) {
        html.insert_str(0, "<!DOCTYPE html>\\n");
    }
    html
}
`;
