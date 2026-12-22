import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
	build as buildXph,
	outDirOf,
	type BuildResult,
	type Config,
	type Contract,
	type Diagnostic,
} from 'xph';
import { RouteError, scanRoutes, type Route } from './routes.js';
import { workerModule } from './js.js';
import { rustRouter } from './rust.js';

export type { Config };
export interface Options {
	/** False checks the project without writing anything. */
	write?: boolean;
}
export interface Result extends BuildResult {
	/** The routes, in the order they are tried; empty when the build failed. */
	routes: Route[];
}

/** The targets a Worker can run, each with how it writes its router. */
const targets = ['js', 'rust'] as const;
type WorkerTarget = (typeof targets)[number];

/** Where the static files go: Workers Static Assets serves this directory. */
export const CLIENT_DIR = 'dist/client';

const exists = (path: string) =>
	stat(path).then(
		() => true,
		() => false,
	);

function error(message: string, filename?: string, hint?: string): Diagnostic {
	return { message, filename, severity: 'error', source: 'xph', start: 0, end: 1, hint };
}

const isOptional = (field: { type: Contract; optional: boolean }) =>
	field.optional ||
	(field.type.kind === 'union' && field.type.types.some((type) => type.kind === 'null'));

/** Whether a prop accepts every string, which is what a route parameter is. */
function takesString(type: Contract): boolean {
	if (type.kind === 'string') return type.pattern === undefined;
	if (type.kind === 'union')
		return (
			type.types.some((member) => takesString(member)) &&
			type.types.every((member) => member.kind === 'null' || takesString(member))
		);
	return false;
}

/**
 * The props a page can't get from its URL. Each route parameter arrives as a string prop of the
 * same name, `undefined` for a rest parameter that matched no segments. The 500 page also gets
 * `error`, the message of the failure.
 */
function propErrors(route: Route, props: Contract, display: string): Diagnostic[] {
	if (props.kind !== 'object') return [];
	const errors: Diagnostic[] = [];
	for (const [name, field] of Object.entries(props.fields)) {
		const param = route.params.find((p) => p.name === name);
		const provided = param ?? (route.status === 500 && name === 'error' ? { rest: true } : null);
		if (!provided) {
			if (!isOptional(field))
				errors.push(
					error(
						`${display} needs the prop ${name}, which its URL does not provide.`,
						route.file,
						route.params.length
							? `Its URL provides ${route.params.map((p) => p.name).join(', ')}. Make ${name} optional, or load it in a server block.`
							: `Make ${name} optional, or load it in a server block.`,
					),
				);
			continue;
		}
		if (!takesString(field.type))
			errors.push(
				error(
					`${display} declares ${name} as another type than string, but ${param ? 'route parameters are' : 'the error is'} strings.`,
					route.file,
				),
			);
		else if (provided.rest && !isOptional(field))
			errors.push(
				error(
					`${display} declares ${name} as required, but it is undefined when ${param ? `the rest parameter matches no segments` : 'the page is requested at /500'}.`,
					route.file,
					`Declare it as \`${name}?: string\`.`,
				),
			);
	}
	return errors;
}

export function workerTarget(config: Config): WorkerTarget {
	if (!(targets as readonly string[]).includes(config.target))
		throw new Error(
			`Cloudflare Workers run the js and rust targets, not '${config.target}'. Set target: 'js' or 'rust' in xph.config.ts.`,
		);
	return config.target as WorkerTarget;
}

/**
 * Build the components, then the router: `worker.js` in outDir for JavaScript, `router.rs`
 * beside outDir for Rust. Static files (`public/` and the built assets) go to `dist/client`.
 */
export async function build(config: Config, options: Options = {}): Promise<Result> {
	const target = workerTarget(config);
	const root = resolve(config.root ?? '.');
	const srcDir = resolve(root, config.srcDir ?? 'src');
	const outDir = resolve(root, outDirOf(config));
	const pagesDir = join(srcDir, 'pages');
	const assetBase = (config.assetBase ?? '/assets/').replace(/\/?$/, '/');
	if (!assetBase.startsWith('/') || assetBase.startsWith('//'))
		throw new Error(
			`assetBase must be a path, such as '/assets/': the Worker serves the assets itself.`,
		);
	if (!(await exists(pagesDir)))
		throw new Error(
			`No pages directory at ${relative(process.cwd(), pagesDir) || pagesDir}. Create ${relative(root, join(pagesDir, 'index.xph'))}.`,
		);

	const write = options.write !== false;
	const result: Result = { ...(await buildXph(config, { write })), routes: [] };
	let routes: Route[];
	try {
		routes = await scanRoutes(pagesDir, srcDir);
	} catch (e) {
		if (!(e instanceof AggregateError)) throw e;
		for (const failure of e.errors as RouteError[])
			result.diagnostics.push(error(failure.message, failure.file));
		return result;
	}
	if (!routes.some((route) => route.status === 200))
		result.diagnostics.push(error(`${relative(root, pagesDir)} has no pages.`));
	const display = (file: string) => relative(srcDir, file).split(sep).join('/');
	for (const route of routes) {
		const component = result.components.get(route.file);
		if (component)
			result.diagnostics.push(...propErrors(route, component.props, display(route.file)));
	}
	if (result.diagnostics.some((d) => d.severity === 'error')) return result;
	result.routes = routes;
	if (!write) return result;

	if (target === 'js') await writeFile(join(outDir, 'worker.js'), workerModule(routes));
	else {
		const path = join(dirname(outDir), 'router.rs');
		const code = rustRouter(routes, { views: basename(outDir) });
		if ((await readFile(path, 'utf8').catch(() => undefined)) !== code) await writeFile(path, code);
	}

	const client = join(root, CLIENT_DIR);
	await rm(client, { recursive: true, force: true });
	await mkdir(client, { recursive: true });
	const publicDir = join(root, 'public');
	if (await exists(publicDir)) await cp(publicDir, client, { recursive: true });
	const assets = join(client, ...assetBase.split('/').filter(Boolean));
	await mkdir(assets, { recursive: true });
	for (const component of result.components.values())
		for (const asset of component.assets)
			await writeFile(join(assets, asset.filename), asset.content);
	return result;
}
