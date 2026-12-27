/**
 * File-based routes, following Astro's rules: how files in `pages/` become routes, the order they
 * are tried in, and the pattern each matches. Astro's own code is the reference for every rule
 * here (`packages/astro/src/core/routing/` in withastro/astro).
 */
import { readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { isServerFile, isShared, pathFrom } from 'xph';

export interface RoutePart {
	content: string;
	dynamic: boolean;
	spread: boolean;
}

export interface Route {
	/** A page is a `.xph` file; an endpoint is a source file in the target's language. */
	type: 'page' | 'endpoint';
	/** The route's source file. */
	file: string;
	/** The path in srcDir without the extension, such as `pages/blog/[slug]`: a page's component id. */
	id: string;
	/** The route as Astro writes it, such as `/blog/[slug]`. */
	route: string;
	segments: RoutePart[][];
	/** Parameter names in the order the pattern captures them. */
	params: { name: string; rest: boolean }[];
	/** The status the page responds with: 404 and 500 for `404.xph` and `500.xph`. */
	status: 200 | 404 | 500;
	/** Whether the path may end in a slash. An endpoint's may not after a file extension. */
	trailingSlash: boolean;
	/** The source of the regular expression the route matches decoded paths with. */
	pattern: string;
}

export class RouteError extends Error {
	constructor(
		message: string,
		readonly file?: string,
	) {
		super(message);
	}
}

const DYNAMIC_SPLIT = /\[(.+?\(.+?\)|.+?)\]/;
const SPREAD = /^\.{3}.+$/;

/** The parts of one segment, such as `[lang]-[version]`. */
function getParts(segment: string, file: string): RoutePart[] {
	if (segment.includes(']['))
		throw new RouteError(`Invalid route ${file}: parameters must be separated.`, file);
	const count = (char: string) => [...segment].filter((c) => c === char).length;
	if (count('[') !== count(']'))
		throw new RouteError(`Invalid route ${file}: brackets are unbalanced.`, file);
	if (/.+\[\.\.\.[^\]]+\]/.test(segment) || /\[\.\.\.[^\]]+\].+/.test(segment))
		throw new RouteError(
			`Invalid route ${file}: a rest parameter must be a whole segment, such as [...path].`,
			file,
		);
	const parts: RoutePart[] = [];
	segment.split(DYNAMIC_SPLIT).forEach((text, i) => {
		if (!text) return;
		const dynamic = i % 2 === 1;
		const content = dynamic ? /([^(]+)$/.exec(text)?.[1] : text;
		if (!content || (dynamic && !/^(?:\.\.\.)?[\w$]+$/.test(content)))
			throw new RouteError(
				`Invalid route ${file}: a parameter name must match /^[a-zA-Z0-9_$]+$/.`,
				file,
			);
		parts.push({ content, dynamic, spread: dynamic && SPREAD.test(content) });
	});
	return parts;
}

const isStatic = (segment: RoutePart[]) => segment.every((part) => !part.dynamic);

/** `/blog/[slug]`, from its segments. */
function routeOf(segments: RoutePart[][]): string {
	return (
		'/' +
		segments
			.map((segment) =>
				segment.map((part) => (part.dynamic ? `[${part.content}]` : part.content)).join(''),
			)
			.join('/')
	);
}

/** The path text a literal part of a file name matches, as Astro reads it. */
export function literalOf(content: string): string {
	return content
		.normalize()
		.replace(/\?/g, '%3F')
		.replace(/#/g, '%23')
		.replace(/%5B/g, '[')
		.replace(/%5D/g, ']');
}

/** The pattern of Astro's default `trailingSlash: 'ignore'`, matched against decoded paths. */
export function patternOf(segments: RoutePart[][], trailingSlash = true): string {
	const path = segments
		.map((segment) => {
			if (segment.length === 1 && segment[0].spread) return '(?:\\/(.*?))?';
			return (
				'\\/' +
				segment
					.map((part) => {
						if (part.spread) return '(.*?)';
						if (part.dynamic) return '([^/]+?)';
						return literalOf(part.content).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
					})
					.join('')
			);
		})
		.join('');
	return `^${path || '\\/'}${segments.length && trailingSlash ? '\\/?$' : '$'}`;
}

/** Astro's `routeComparator`: the order routes are tried in. */
export function compareRoutes(a: Route, b: Route): number {
	const common = Math.min(a.segments.length, b.segments.length);
	for (let index = 0; index < common; index++) {
		const x = a.segments[index];
		const y = b.segments[index];
		const xStatic = isStatic(x);
		const yStatic = isStatic(y);
		if (xStatic && yStatic) {
			const xContent = x.map((part) => part.content).join('');
			const yContent = y.map((part) => part.content).join('');
			if (xContent !== yContent) return xContent.localeCompare(yContent);
		}
		if (xStatic !== yStatic) return xStatic ? -1 : 1;
		const xAllDynamic = x.every((part) => part.dynamic);
		const yAllDynamic = y.every((part) => part.dynamic);
		if (xAllDynamic !== yAllDynamic) return xAllDynamic ? 1 : -1;
		const xSpread = x.some((part) => part.spread);
		const ySpread = y.some((part) => part.spread);
		if (xSpread !== ySpread) return xSpread ? 1 : -1;
	}
	const aLength = a.segments.length;
	const bLength = b.segments.length;
	if (aLength !== bLength) {
		const aRest = a.segments.at(-1)?.some((part) => part.spread);
		const bRest = b.segments.at(-1)?.some((part) => part.spread);
		if (aRest !== bRest && Math.abs(aLength - bLength) === 1) {
			if (aLength > bLength && aRest) return 1;
			if (bLength > aLength && bRest) return -1;
		}
		return aLength > bLength ? -1 : 1;
	}
	return a.route.localeCompare(b.route);
}

/** Whether two segments match the same paths: `[a]` and `[b]` do, `[a]` and `[...b]` don't. */
function sameSegment(a: RoutePart[], b: RoutePart[]): boolean {
	return (
		a.length === b.length &&
		a.every(
			(part, i) =>
				part.dynamic === b[i].dynamic &&
				part.spread === b[i].spread &&
				(part.dynamic || part.content === b[i].content),
		)
	);
}

/** Two routes of which one can never match. Astro warns about these; here they fail the build. */
function collision(a: Route, b: Route): boolean {
	return (
		a.segments.length === b.segments.length &&
		a.segments.every((segment, i) => sameSegment(segment, b.segments[i]))
	);
}

/**
 * The routes of the files in `pagesDir`, in the order they are tried: `.xph` files are pages, and
 * those with an extension in `endpoints`, such as `.ts`, are endpoints. Names starting with `_` or
 * `.` are skipped, with everything in such directories, except for `.well-known`, and so is shared
 * server code (`.server.xph`). `srcDir` gives component ids.
 */
export async function scanRoutes(
	pagesDir: string,
	srcDir: string,
	endpoints: readonly string[] = [],
): Promise<Route[]> {
	const routes: Route[] = [];
	const errors: RouteError[] = [];
	const display = (path: string) => pathFrom(srcDir, path);

	async function walk(directory: string, parents: RoutePart[][]) {
		const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
			a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
		);
		for (const entry of entries) {
			const path = join(directory, entry.name);
			const isDir = entry.isDirectory();
			const extension = isDir ? '' : extname(entry.name);
			const isPage = extension === '.xph';
			if (!isDir && !(entry.isFile() && (isPage || endpoints.includes(extension)))) continue;
			if (entry.name.endsWith('.d.ts') || isShared(entry.name) || isServerFile(entry.name))
				continue;
			const name = extension ? entry.name.slice(0, -extension.length) : entry.name;
			if (name.startsWith('_') || (entry.name.startsWith('.') && entry.name !== '.well-known'))
				continue;
			let parts: RoutePart[];
			try {
				parts = getParts(name, display(path));
			} catch (e) {
				if (!(e instanceof RouteError)) throw e;
				errors.push(e);
				continue;
			}
			const segments = !isDir && name === 'index' ? parents : [...parents, parts];
			if (isDir) {
				await walk(path, segments);
				continue;
			}
			const params = segments
				.flat()
				.filter((part) => part.dynamic)
				.map((part) => ({
					name: part.spread ? part.content.slice(3) : part.content,
					rest: part.spread,
				}));
			const repeated = params.find((p, i) => params.findIndex((q) => q.name === p.name) !== i);
			if (repeated) {
				errors.push(
					new RouteError(
						`Invalid route ${display(path)}: the parameter ${repeated.name} appears twice.`,
						path,
					),
				);
				continue;
			}
			const route = routeOf(segments);
			const isError = route === '/404' || route === '/500';
			if (isError && !isPage) {
				errors.push(
					new RouteError(`${display(path)} must be a page: ${route.slice(1)}.xph.`, path),
				);
				continue;
			}
			const trailingSlash = isPage || !/\/[^/]+\.\w+$/.test(route);
			routes.push({
				type: isPage ? 'page' : 'endpoint',
				file: path,
				id: display(path).slice(0, -extension.length),
				route,
				segments,
				params,
				status: route === '/404' ? 404 : route === '/500' ? 500 : 200,
				trailingSlash,
				pattern: patternOf(segments, trailingSlash),
			});
		}
	}

	await walk(pagesDir, []);
	for (let i = 0; i < routes.length; i++)
		for (let j = i + 1; j < routes.length; j++)
			if (collision(routes[i], routes[j]))
				errors.push(
					new RouteError(
						`${display(routes[i].file)} and ${display(routes[j].file)} both serve ${routes[i].route}. Remove or rename one of them.`,
						routes[j].file,
					),
				);
	if (errors.length) throw new AggregateError(errors, errors.map((e) => e.message).join('\n'));
	return routes.sort(compareRoutes);
}
