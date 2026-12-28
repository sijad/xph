import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { ResolverFactory } from 'rolldown/experimental';
import { aliasesOf, aliasTargets } from './aliases.js';
import { isDependency } from './context.js';
import { isInside } from './paths.js';
import * as ts from './ts.js';

/*
 * Components of npm packages, and those that index files export by name. Imports lead to the same
 * files as in Vite, and so in Astro.
 */

const resolver = new ResolverFactory({
	// pnpm sets NODE_PATH for commands, to packages that neither Node's `import` nor Vite finds.
	nodePath: false,
	conditionNames: ['module', 'node', 'import', 'default'],
	mainFields: ['module', 'main'],
	extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
	// TypeScript code names its files as they are once compiled.
	extensionAlias: { '.js': ['.js', '.ts', '.tsx'], '.mjs': ['.mjs', '.mts'] },
});

/** Look for files again: a package may be installed or updated since. */
export function forgetPackages() {
	resolver.clearCache();
	nodeResolver.clearCache();
	for (const runtime of runtimeResolvers.values()) runtime.clearCache();
}

/** Whether a specifier is a package's, not a path. */
export const isBare = (specifier: string) =>
	!/^\.\.?(?:\/|$)/.test(specifier) && !isAbsolute(specifier);

/** A real path as one in `root`, which may itself be named through a symlink. */
function inRoot(path: string, root: string): string {
	let real: string;
	try {
		real = realpathSync(root);
	} catch {
		return path;
	}
	return isInside(real, path) ? join(root, relative(real, path)) : path;
}

/** The file that an import leads to, through aliases and packages, or why there is none. */
export function resolveModule(
	specifier: string,
	directory: string,
	root: string,
): { file?: string; error?: string } {
	for (const target of aliasTargets(specifier, directory)) {
		const { path } = resolver.sync(directory, target);
		if (path) return { file: inRoot(path, root) };
	}
	const { path, error } = resolver.sync(directory, specifier);
	return path ? { file: inRoot(path, root) } : { error };
}

/**
 * The file of a component that `directory` imports, by its real path if a symlink leads to it, so
 * that it is not taken for another component. Symlinks to both, such as to the project, stay.
 */
export function realComponent(file: string, directory: string, root: string): string {
	let shared = resolve(directory);
	while (!isInside(shared, file) && dirname(shared) !== shared) shared = dirname(shared);
	try {
		const real = realpathSync(file);
		return real === join(realpathSync(shared), relative(shared, file)) ? file : inRoot(real, root);
	} catch {
		return file;
	}
}

const nodeResolver = new ResolverFactory({
	nodePath: false,
	conditionNames: ['node', 'import', 'module-sync', 'default'],
	mainFields: ['main'],
	extensions: ['.js', '.json', '.node'],
});

/** Resolvers for other runtimes than Node, by their export conditions. */
const runtimeResolvers = new Map<string, ResolverFactory>();

/** How the runtime with these export conditions, or Node, finds a package's modules. */
function runtimeResolver(conditions?: string[]): ResolverFactory {
	if (!conditions) return nodeResolver;
	const key = conditions.join();
	let found = runtimeResolvers.get(key);
	if (!found) {
		found = new ResolverFactory({
			nodePath: false,
			conditionNames: [...conditions, 'import', 'default'],
			mainFields: ['module', 'main'],
			extensions: ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
		});
		runtimeResolvers.set(key, found);
	}
	return found;
}

/**
 * The file that the server must import for a package's specifier in `directory`, if the project's
 * root leads to another or none: packages can have dependencies that the project does not, and
 * `imports` of their own, such as `#db`.
 */
export function ownDependency(
	specifier: string,
	directory: string,
	root: string,
	conditions?: string[],
): string | undefined {
	if (!isBare(specifier) || isBuiltin(specifier)) return;
	const runtime = runtimeResolver(conditions);
	const { path } = runtime.sync(resolve(directory), specifier);
	if (!path || path === runtime.sync(resolve(root), specifier).path) return;
	return inRoot(path, resolve(root));
}

/**
 * The component that a package's specifier, such as `ui/button`, names. One that is missing is an
 * error, unless it may be an `alias` of a missing file.
 */
export function packageComponent(
	specifier: string,
	directory: string,
	root: string,
	alias: boolean,
): string | undefined {
	if (!isBare(specifier)) return;
	const { file, error } = resolveModule(specifier, directory, root);
	if (file?.endsWith('.xph')) return file;
	if (specifier.endsWith('.xph') && !alias)
		throw new Error(`Cannot find the component "${specifier}"${error ? `: ${error}` : '.'}`);
}

/** What a module exports from others: by name, and with `export *`. */
interface Reexports {
	/** `name` is the export of the other module, or `*` for all of them as an object. */
	named: Map<string, { from: string; name: string }>;
	all: string[];
	/** The names of its own exports, which hide those of `export *`. */
	own: Set<string>;
}
const parsed = new Map<string, { code: string; reexports: Reexports }>();

/** The names of the values that a statement such as `export const a = 1` exports. */
function declaredExports(n: ts.Statement): string[] {
	const modifiers = (n as { modifiers?: Iterable<ts.Node> }).modifiers ?? [];
	const kinds = new Set([...modifiers].map(({ kind }) => kind));
	if (!kinds.has(ts.SyntaxKind.ExportKeyword) || kinds.has(ts.SyntaxKind.DeclareKeyword)) return [];
	if (ts.isVariableStatement(n))
		return n.declarationList.declarations.flatMap(({ name }) => boundNames(name));
	if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return [];
	const { name } = n as { name?: ts.Node };
	return name && ts.isIdentifier(name) ? [name.text] : [];
}

/** The names that a declaration binds, also by destructuring. */
function boundNames(name: ts.BindingName): string[] {
	if (ts.isIdentifier(name)) return [name.text];
	return [...name.elements].flatMap((element) =>
		ts.isBindingElement(element) && element.name ? boundNames(element.name) : [],
	);
}

function reexportsOf(file: string): Reexports {
	const code = readFileSync(file, 'utf8');
	const known = parsed.get(file);
	if (known?.code === code) return known.reexports;
	const named: Reexports['named'] = new Map();
	const all: string[] = [];
	const own = new Set<string>();
	const imported: Reexports['named'] = new Map();
	const locals: [exported: string, local: string][] = [];
	for (const n of /\bfrom\b/.test(code) ? ts.parse(file, code).statements : []) {
		if (ts.isImportDeclaration(n)) {
			const from = (n.moduleSpecifier as ts.StringLiteral).text;
			const { name, namedBindings } = n.importClause ?? {};
			if (name) imported.set(name.text, { from, name: 'default' });
			if (namedBindings && ts.isNamespaceImport(namedBindings))
				imported.set(namedBindings.name.text, { from, name: '*' });
			else if (namedBindings)
				for (const binding of (namedBindings as ts.NamedImports).elements)
					imported.set(binding.name.text, {
						from,
						name: (binding.propertyName ?? binding.name).text,
					});
		} else if (ts.isExportDeclaration(n)) {
			const from = n.moduleSpecifier && (n.moduleSpecifier as ts.StringLiteral).text;
			const clause = n.exportClause;
			if (!clause) {
				if (from) all.push(from);
			} else if (ts.isNamespaceExport(clause)) {
				if (from) named.set(clause.name.text, { from, name: '*' });
			} else
				for (const binding of clause.elements) {
					const name = (binding.propertyName ?? binding.name).text;
					if (from) named.set(binding.name.text, { from, name });
					// Types are gone when the module runs.
					else if (n.isTypeOnly || binding.isTypeOnly) continue;
					else locals.push([binding.name.text, name]);
				}
		} else if (ts.isExportAssignment(n) && ts.isIdentifier(n.expression))
			locals.push(['default', n.expression.text]);
		else for (const name of declaredExports(n)) own.add(name);
	}
	for (const [exported, local] of locals) {
		const source = imported.get(local);
		if (source) named.set(exported, source);
		else own.add(exported);
	}
	const reexports = { named, all, own };
	parsed.set(file, { code, reexports });
	if (parsed.size > 2000) parsed.delete(parsed.keys().next().value!);
	return reexports;
}

/**
 * The component that a module exports as `path`, such as `['Button']`, or `['Form', 'Input']` for
 * one in a namespace. The files read on the way are added to `read`.
 */
export function exportedComponent(
	file: string,
	path: string[],
	root: string,
	read: Set<string>,
	seen = new Set<string>(),
): string | undefined {
	const key = `${file}\0${path.join('.')}`;
	if (!path.length || seen.has(key) || !/\.[cm]?[jt]sx?$/.test(file)) return;
	seen.add(key);
	let reexports: Reexports;
	try {
		reexports = reexportsOf(file);
	} catch {
		return;
	}
	read.add(file);
	const [first, ...rest] = path;
	const follow = (from: string, names: string[]) => {
		const target = resolveModule(from, dirname(file), root).file;
		if (!target) return;
		if (target.endsWith('.xph'))
			return names.length === 1 && names[0] === 'default' ? target : undefined;
		return exportedComponent(target, names, root, read, seen);
	};
	const named = reexports.named.get(first);
	if (named) return follow(named.from, named.name === '*' ? rest : [named.name, ...rest]);
	// `export *` leaves out the default export, and those that the module has itself.
	if (first !== 'default' && !reexports.own.has(first))
		for (const from of reexports.all) {
			const found = follow(from, path);
			if (found) return found;
		}
}

/** What package managers write on every install, so that it tells when packages change. */
const INSTALL_STATE = [
	'node_modules/.package-lock.json',
	'node_modules/.pnpm/lock.yaml',
	'node_modules/.modules.yaml',
	'node_modules/.yarn-state.yml',
	'node_modules/.yarn-integrity',
	'bun.lock',
];

/**
 * The files that tell when the packages change that `importer` can import. Before the first
 * install, those that it may create.
 */
export function packageInputs(importer: string): string[] {
	const { files } = aliasesOf(dirname(importer));
	const missing: string[] = [];
	for (let directory = dirname(importer); ; directory = dirname(directory)) {
		const state = INSTALL_STATE.map((name) => join(directory, name));
		const found = state.filter((file) => existsSync(file));
		if (found.length) return [...found, ...files];
		if (!isDependency(directory) && existsSync(join(directory, 'package.json')))
			missing.push(...state);
		if (dirname(directory) === directory) return [...missing, ...files];
	}
}

/**
 * Rolldown plugin: index files can export components, which build-time code ignores. In the
 * browser they are what Astro makes of its own: a function that says so in development, or `{}`.
 */
export const componentStubs = (browser?: { dev: boolean }) => ({
	name: 'xph-components',
	load(id: string) {
		if (!id.endsWith('.xph')) return;
		if (!browser) return 'export default undefined;';
		if (!browser.dev) return 'export default {};';
		const message = `xph components cannot be used in the browser.\nTried to render "${id}".`;
		return `export default () => { throw new Error(${JSON.stringify(message)}); };`;
	},
});
