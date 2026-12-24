import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverOptions, ts, type Diagnostic } from 'xph';
import { error, pathIn, type Project } from './project.js';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'ALL'];

/** Types of the runtime: its source when this runs from source, as in tests. */
const RUNTIME = ts.typescriptName(
	fileURLToPath(
		new URL(`./runtime.${import.meta.url.endsWith('.ts') ? 'ts' : 'd.ts'}`, import.meta.url),
	),
);

interface Module {
	file: string;
	/** Where each of its exports is named. */
	exports: Map<string, [start: number, end: number]>;
	/** Whether it has an `export * from`, whose names are not known without types. */
	exportsAll: boolean;
}

async function readModule(file: string): Promise<Module> {
	const module: Module = { file, exports: new Map(), exportsAll: false };
	const { statements } = ts.parse(ts.typescriptName(file), await readFile(file, 'utf8'));
	const add = (name: ts.Node & { text: string }) =>
		module.exports.set(name.text, [name.end - name.text.length, name.end]);
	for (const statement of statements) {
		if (ts.isExportAssignment(statement)) {
			module.exports.set('default', [statement.expression.pos, statement.expression.end]);
		} else if (ts.isExportDeclaration(statement)) {
			if (statement.isTypeOnly) continue;
			const { exportClause } = statement;
			if (!exportClause) module.exportsAll = true;
			else if (ts.isNamedExports(exportClause))
				for (const element of exportClause.elements) if (!element.isTypeOnly) add(element.name);
		} else if (
			(ts.isVariableStatement(statement) ||
				ts.isFunctionDeclaration(statement) ||
				ts.isClassDeclaration(statement)) &&
			statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
		) {
			if (ts.isVariableStatement(statement)) {
				for (const { name } of statement.declarationList.declarations)
					if (ts.isIdentifier(name)) add(name);
			} else if (statement.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword))
				module.exports.set('default', [statement.pos, statement.end]);
			else if (statement.name) add(statement.name);
		}
	}
	return module;
}

/** The project's declaration files with globals or modules, such as `worker-configuration.d.ts`. */
async function globalDeclarations(config: unknown): Promise<string[]> {
	if (typeof config !== 'string') return [];
	const names = ts
		.api()
		.parseConfigFile(config)
		.fileNames.filter((name) => /\.d\.[cm]?ts$/.test(name) && existsSync(name));
	const texts = await Promise.all(names.map((name) => readFile(name, 'utf8')));
	return names.filter((name, i) => ts.hasGlobalEffects(ts.parse(name, texts[i])));
}

/** A file that assigns exports to the types they must have, whose errors are about the exports. */
interface Assignments {
	name: string;
	code: string;
	module: Module;
	/** Where each assignment ends in `code`, with the export it is about. */
	ends: { end: number; name: string }[];
}

function assignments(module: Module, types: Record<string, string>): Assignments {
	const { file } = module;
	let code = `import type { APIRoute, MiddlewareHandler } from ${JSON.stringify(RUNTIME)};\n`;
	code += `import * as module from ${JSON.stringify('./' + basename(file))};\n`;
	const ends: Assignments['ends'] = [];
	for (const [name, type] of Object.entries(types)) {
		if (!module.exports.has(name)) continue;
		code += `export const _${ends.length}: ${type} = module.${name};\n`;
		ends.push({ end: code.length, name });
	}
	return { name: ts.typescriptName(file.replace(/\.ts$/, '.check.mts')), code, module, ends };
}

/** Types that `wrangler types` declares, for a project that hasn't run it. */
const WORKER_TYPES = /'(?:Request|Response|Headers|URL|ExportedHandler|Env|cloudflare:\w+)'/;

/**
 * Checks what endpoints, middleware and `handlers.ts` export, and their types, with the options
 * that server blocks are checked with. JavaScript files are only checked for what they export.
 */
export async function checkModules(project: Project): Promise<Diagnostic[]> {
	const { srcDir, routes, middleware, handlers } = project;
	const diagnostics: Diagnostic[] = [];
	const checks: Assignments[] = [];
	const check = async (file: string, types: Record<string, string>, missing?: [string, string]) => {
		const module = await readModule(file);
		if (missing && !module.exportsAll && !Object.keys(types).some((n) => module.exports.has(n)))
			diagnostics.push(error(missing[0], file, missing[1]));
		if (file.endsWith('.ts')) checks.push(assignments(module, types));
	};
	const endpointTypes = Object.fromEntries(METHODS.map((method) => [method, 'APIRoute']));
	for (const { type, file } of routes)
		if (type === 'endpoint')
			await check(file, endpointTypes, [
				`${pathIn(srcDir, file)} exports no handler.`,
				'Export a function named after each method it handles, such as GET or POST, or ALL. If it is not an endpoint, start its name with _ or move it out of pages.',
			]);
	if (middleware)
		await check(middleware, { onRequest: 'MiddlewareHandler' }, [
			`${pathIn(srcDir, middleware)} does not export onRequest.`,
			'Export it as `export const onRequest: MiddlewareHandler = (context, next) => next();`.',
		]);
	// `ExportedHandler` itself has an optional `fetch`, which is fine.
	if (handlers)
		await check(handlers, {
			default: 'typeof module.default extends { fetch: object } ? never : unknown',
		});
	if (!checks.length) return diagnostics;

	const options = serverOptions(srcDir);
	const program = ts.createProgram(
		new Map(checks.map(({ name, code }) => [name, code])),
		{ ...options, allowJs: true, checkJs: false },
		{ roots: await globalDeclarations(options.configFilePath) },
	);
	const sources = checks.map(({ module }) => ts.typescriptName(module.file));
	const names = [...sources, ...checks.map(({ name }) => name)];
	const report = (d: ts.Diagnostic, file: string, [start, end]: [number, number], text: string) => {
		// Plain JavaScript in a project without tsconfig.json; and files outside its rootDir.
		if ((d.code >= 7000 && d.code < 7100 && !options.configFilePath) || d.code === 6059) return;
		diagnostics.push({
			message: text,
			filename: file,
			severity: 'error',
			source: 'typescript',
			code: `TS${d.code}`,
			start,
			end,
			hint:
				[2304, 2307, 2552, 2580, 2584].includes(d.code) && WORKER_TYPES.test(text)
					? 'Run `npx wrangler types`, which declares the types of Workers, and include worker-configuration.d.ts in tsconfig.json.'
					: undefined,
		});
	};
	for (const [i, { name, module, ends }] of checks.entries()) {
		const { file } = module;
		const own = program.diagnostics(sources[i], names);
		for (const d of own.syntax.length ? own.syntax : own.types)
			report(d, file, [d.pos, Math.max(d.end, d.pos + 1)], ts.message(d));
		if (own.syntax.length) continue;
		for (const d of program.diagnostics(name, names).types) {
			const about = ends.find(({ end }) => d.pos < end)?.name;
			const range = about && module.exports.get(about);
			if (!range) continue;
			report(
				d,
				file,
				range,
				about === 'default'
					? `${pathIn(srcDir, file)} exports a fetch handler, but the router answers requests. Use an endpoint or src/middleware.ts.`
					: `${about}: ${ts.message(d)}`,
			);
		}
	}
	program.dispose();
	return diagnostics;
}
