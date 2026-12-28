import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import {
	assetBaseOf,
	build as buildXph,
	outDirOf,
	pathFrom,
	projectPaths,
	type BuildResult,
	type Config,
	type Contract,
	type Diagnostic,
} from 'xph';
import { RouteError, scanRoutes, type Route } from './routes.js';
import { js } from './js.js';
import { error, type Backend, type Project } from './project.js';
import { rust } from './rust.js';

export type { Config };
export interface Options {
	/** False checks the project without writing anything. */
	write?: boolean;
}
export interface Result extends BuildResult {
	/** The routes, in the order they are tried; empty when the build failed. */
	routes: Route[];
}

/** The targets a Worker can run. */
const backends = new Map<string, Backend>([
	['js', js],
	['rust', rust],
]);

/** The export conditions of packages in Workers, as in Cloudflare's Vite plugin, and so in Astro. */
const CONDITIONS = ['workerd', 'worker', 'module', 'browser'];

/** Where the static files go: Workers Static Assets serves this directory. */
export const CLIENT_DIR = 'dist/client';

const exists = (path: string) =>
	stat(path).then(
		() => true,
		() => false,
	);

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

function backendOf(config: Config): Backend {
	const backend = backends.get(config.target);
	if (!backend)
		throw new Error(
			`Cloudflare Workers run the js and rust targets, not '${config.target}'. Set target: 'js' or 'rust' in xph.config.ts.`,
		);
	return backend;
}

/**
 * Lets browsers keep the built assets, whose names change with their content. Not when `public/`
 * has files of its own in that directory. The rule comes last and replaces what `/*` may set.
 */
async function writeHeaders(client: string, assetBase: string) {
	const path = join(client, '_headers');
	const own = await readFile(path, 'utf8').catch(() => '');
	if (own.split(/\r?\n/).includes(`${assetBase}*`)) return;
	const rule = `${assetBase}*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable\n`;
	await writeFile(path, own ? `${own.trimEnd()}\n\n${rule}` : rule);
}

/**
 * Build the components, then the router: `router.js` in outDir for JavaScript, `router.rs`
 * beside outDir for Rust. Static files (`public/` and the built assets) go to `dist/client`.
 */
export async function build(config: Config, options: Options = {}): Promise<Result> {
	const backend = backendOf(config);
	const { root, srcDir } = projectPaths(config);
	const outDir = resolve(root, outDirOf(config));
	const pagesDir = join(srcDir, 'pages');
	const assetBase = assetBaseOf(config);
	if (!assetBase.startsWith('/') || assetBase.startsWith('//'))
		throw new Error(
			`assetBase must be a path, such as '/assets/': the Worker serves the assets itself.`,
		);
	if (!(await exists(pagesDir)))
		throw new Error(
			`No pages directory at ${relative(process.cwd(), pagesDir) || pagesDir}. Create ${relative(root, join(pagesDir, 'index.xph'))}.`,
		);

	const write = options.write !== false;
	const result: Result = {
		...(await buildXph(config, { write, conditions: CONDITIONS })),
		routes: [],
	};
	let routes: Route[];
	try {
		routes = await scanRoutes(pagesDir, srcDir, backend.endpoints);
	} catch (e) {
		if (!(e instanceof AggregateError)) throw e;
		for (const failure of e.errors as RouteError[])
			result.diagnostics.push(error(failure.message, failure.file));
		return result;
	}
	if (!routes.some((route) => route.status === 200))
		result.diagnostics.push(error(`${relative(root, pagesDir)} has no pages.`));
	for (const route of routes) {
		const component = result.components.get(route.file);
		if (component)
			result.diagnostics.push(...propErrors(route, component.props, pathFrom(srcDir, route.file)));
	}
	const find = async (paths: readonly string[]) => {
		for (const path of paths) if (await exists(join(srcDir, path))) return join(srcDir, path);
	};
	const project: Project = {
		srcDir,
		outDir,
		routes,
		middleware: await find(backend.middleware),
	};
	result.diagnostics.push(...(await backend.check(project)));
	if (result.diagnostics.some((d) => d.severity === 'error')) return result;
	result.routes = routes;
	if (!write) return result;

	await backend.write(project);

	const client = join(root, CLIENT_DIR);
	await rm(client, { recursive: true, force: true });
	await mkdir(client, { recursive: true });
	const publicDir = join(root, 'public');
	if (await exists(publicDir)) await cp(publicDir, client, { recursive: true });
	const assets = join(client, ...assetBase.split('/').filter(Boolean));
	const onlyBuilt = !(await exists(assets));
	await mkdir(assets, { recursive: true });
	for (const component of result.components.values())
		for (const asset of component.assets)
			await writeFile(join(assets, asset.filename), asset.content);
	if (onlyBuilt && assets !== client) await writeHeaders(client, assetBase);
	return result;
}
