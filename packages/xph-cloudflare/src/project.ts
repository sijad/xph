import { relative, sep } from 'node:path';
import type { Diagnostic } from 'xph';
import type { Route } from './routes.js';

/** What a router is generated from. */
export interface Project {
	srcDir: string;
	outDir: string;
	/** In the order they are tried. */
	routes: Route[];
	/** The module that runs before the routes. */
	middleware?: string;
	/** The module with the Worker's handlers other than `fetch`. */
	handlers?: string;
}

/** A language the Worker can be in: its source files, and how its router is written. */
export interface Backend {
	/** Extensions of the files in `pages/` that are endpoints. */
	endpoints: readonly string[];
	/** Where the middleware may be, in srcDir; the first that exists is used. */
	middleware: readonly string[];
	/** Where the Worker's other handlers may be, in srcDir. */
	handlers: readonly string[];
	/** Problems of the endpoints, middleware and handlers. */
	check(project: Project): Promise<Diagnostic[]>;
	write(project: Project): Promise<void>;
}

export function error(
	message: string,
	filename?: string,
	hint?: string,
	[start, end]: [start: number, end: number] = [0, 1],
): Diagnostic {
	return { message, filename, severity: 'error', source: 'xph', start, end, hint };
}

/** A file's path in srcDir, with `/` separators. */
export const pathIn = (srcDir: string, file: string) => relative(srcDir, file).split(sep).join('/');
