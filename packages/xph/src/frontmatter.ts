import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { Root } from 'postcss';
import * as ts from './ts.js';
import { aliasesOf, aliasTargets, withoutAlias } from './aliases.js';
import { decodeHTMLAttribute } from 'entities';
import {
	parseTemplate,
	isTemplateElement,
	templateChildren,
	type TemplateNode,
	type TemplateRoot,
} from './astro.js';
import {
	contract,
	hasFunction,
	interfaceContract,
	SAFE_HTML,
	SyntaxOnlyContractError,
	typeScriptType,
} from './contracts.js';
import { contractResolver } from './resolved-contracts.js';
import { SAFE_HTML_TYPE } from './safe-html.js';
import { literalValue, serializable } from './literal.js';
import { addInputs, isDependency, type CompileContext } from './context.js';
import { isShared } from './components.js';
import {
	exportedComponent,
	isBare,
	packageComponent,
	packageInputs,
	realComponent,
	resolveModule,
} from './packages.js';
import {
	INTERNAL_PREFIX,
	sharedCallback,
	type Expressions,
	type SharedImport,
} from './expressions.js';
import { isCSSModule, isRemote, isStylesheet } from './bundle.js';
import { readCSSModule } from './styles.js';
import { ISLAND_FILE, islandName, islandPath, rendererFor, type Island } from './islands.js';
import type { Contract, Mapping } from './types.js';

interface SvgImport {
	/** Root `<svg>` attributes, used as overridable defaults. */
	attributes: { name: string; value: string | true }[];
	content: string;
}
export interface Frontmatter {
	code: string;
	/** Source offset of `code`. */
	start: number;
	/** Declarations that precede the template expressions in the virtual TypeScript file. */
	prefix: string;
	prefixMappings: Mapping[];
	/** Constants whose values are literal data, read without running anything. */
	constants: Record<string, unknown>;
	/** Names the frontmatter binds to values: constants and value imports. */
	constantNames: string[];
	/** Statements bundled and run at build time when the component needs a runtime. */
	executable: string;
	/** Why the frontmatter must run (the first statement outside the literal tier), if it must. */
	runtime?: string;
	/** Imported stylesheets, in order. Those of CSS modules are already read, by file, for their class names. */
	cssImports: { path: string; sheets?: Map<string, Root> }[];
	/** The names bound to all the classes of a CSS module, and whether the classes are known. */
	cssModules: Map<string, boolean>;
	svgImports: Map<string, SvgImport>;
	/** Shared server code that the template can read without a callback, by name. */
	sharedImports: Map<string, SharedImport>;
	/** Components of other frameworks, by the name they are used as. */
	islands: Map<string, Island>;
	/** What the frontmatter imports each value from, to say why it is no component. */
	valueImports: Map<string, string>;
}

/** `SafeHTML` in the virtual file, where the component may use that name for something else. */
const SAFE_HTML_NAME = INTERNAL_PREFIX + 'SafeHTML';

// The JSX namespace is module-local, found through the `@jsx` pragma, rather than global:
// virtual files that share a program (e.g. open files in one tsgo project) would otherwise
// redeclare each other's JSX types and see each other's element attributes.
const JSX_PRELUDE = `/** @jsx __xph */\nexport {};\ntype ${SAFE_HTML_NAME} = ${SAFE_HTML_TYPE};\ndeclare namespace __xph { namespace JSX { type Element = string & { readonly __xphMarkup: unique symbol } & ${SAFE_HTML_NAME}; type ElementType = string | ((props: any) => Element); interface IntrinsicElements { [name: string]: any } } }\nimport JSX = __xph.JSX;\n`;

/** Classify frontmatter statements, resolve Props/Server contracts and declare template globals. */
export async function analyzeFrontmatter(
	ctx: CompileContext,
	ast: TemplateRoot,
): Promise<Frontmatter> {
	const { source, filename, result } = ctx;
	const front = ast.children.find((n) => n.type === 'frontmatter');
	const code = front?.type === 'frontmatter' ? front.value : '';
	const start = front ? source.indexOf('---') + 3 : 0;
	const sf = ts.parse(filename + '.ts', code);
	const fm: Frontmatter = {
		code,
		start,
		prefix: JSX_PRELUDE,
		prefixMappings: [],
		constants: {},
		constantNames: [],
		executable: '',
		cssImports: [],
		cssModules: new Map(),
		svgImports: new Map(),
		islands: new Map(),
		sharedImports: new Map(),
		valueImports: new Map(),
	};
	// Its aliases decide what imports mean, those of the component's scripts and types too.
	if (/\bimport\b/.test(source)) addInputs(ctx, aliasesOf(dirname(filename)).files);
	// An update can change what a package's component imports, but not the component.
	if (isDependency(filename)) watchPackages(ctx);
	const report = (e: unknown, node: ts.Node) =>
		ctx.error((e as Error).message, start + node.getStart(sf), start + node.end);
	// Copy a statement into the virtual file, mapping it back to its frontmatter source.
	const declare = (text: string, node: ts.Node) => {
		const generatedStart = fm.prefix.length;
		fm.prefix += text + '\n';
		const removed = node.getText(sf).length - text.length;
		fm.prefixMappings.push({
			generatedStart,
			generatedEnd: fm.prefix.length - 1,
			sourceStart: start + node.getStart(sf) + Math.max(0, removed),
			sourceEnd: start + node.end,
		});
	};
	const unexported = (node: ts.Node) => node.getText(sf).replace(/^export\s+/, '');
	// A statement that also runs when the component needs a runtime (runtime tier).
	const execute = (text: string, node: ts.Node) => {
		fm.executable += text + '\n';
		declare(text, node);
	};
	const needsRuntime = (reason: string) => (fm.runtime ??= reason);
	const uses = bindingUses(source, ast, sf);

	for (const n of sf.statements) {
		try {
			if (ts.isImportDeclaration(n))
				await analyzeImport(ctx, fm, n, sf, uses, execute, needsRuntime);
			else if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n))
				declare(unexported(n), n);
			else if (ts.isVariableStatement(n) && n.declarationList.flags & ts.NodeFlags.Const) {
				// `declare const` exists only for types (e.g. `unique symbol` brands).
				if (n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
					declare(unexported(n), n);
					continue;
				}
				for (const d of n.declarationList.declarations)
					if (!ts.isIdentifier(d.name))
						throw new Error('Build-time constants require identifier names.');
				execute(unexported(n), n);
				for (const d of n.declarationList.declarations) {
					const name = (d.name as ts.Identifier).text;
					fm.constantNames.push(name);
					try {
						if (!d.initializer) throw new Error('missing initializer');
						const value = literalValue(d.initializer, fm.constants);
						serializable(value);
						fm.constants[name] = value;
					} catch {
						needsRuntime(`const ${name}`);
					}
				}
			} else if (
				ts.isFunctionDeclaration(n) ||
				ts.isExpressionStatement(n) ||
				ts.isIfStatement(n) ||
				ts.isForStatement(n) ||
				ts.isForOfStatement(n) ||
				ts.isWhileStatement(n)
			) {
				execute(n.getText(sf), n);
				needsRuntime(
					ts.isFunctionDeclaration(n)
						? `function ${n.name?.text ?? ''}`.trim()
						: ts.isExpressionStatement(n)
							? 'statement'
							: ts.isIfStatement(n)
								? 'if statement'
								: 'loop',
				);
			} else throw new Error('Unsupported frontmatter statement: ' + ts.SyntaxKind[n.kind]);
		} catch (e) {
			report(e, n);
		}
	}
	if (isFragment(ctx, fm, 'Fragment'))
		fm.prefix +=
			'declare function Fragment(props: { slot?: string; "set:html"?: string; children?: unknown }): JSX.Element;\n';

	const aliases = new Map<string, ts.TypeNode | ts.InterfaceDeclaration>();
	for (const n of sf.statements) {
		if (ts.isInterfaceDeclaration(n)) aliases.set(n.name.text, n);
		if (ts.isTypeAliasDeclaration(n)) aliases.set(n.name.text, n.type);
	}
	// Built in, unless the component binds that name itself, such as by importing it from `xph`.
	const safeHTML = !aliases.has('SafeHTML') && !imports(sf, 'SafeHTML');
	if (safeHTML) {
		aliases.set('SafeHTML', SAFE_HTML);
		fm.prefix += `type SafeHTML = ${SAFE_HTML_NAME};\n`;
	}
	let resolveContract: ReturnType<typeof contractResolver> | undefined;
	for (const name of ['Props', 'Server'] as const) {
		const n = aliases.get(name);
		if (!n) {
			fm.prefix += `interface ${name} {}\n`;
			continue;
		}
		try {
			let schema: Contract;
			try {
				schema = ts.isInterfaceDeclaration(n)
					? interfaceContract(n, aliases)
					: contract(n, aliases);
			} catch (e) {
				if (!(e instanceof SyntaxOnlyContractError)) throw e;
				resolveContract ??= contractResolver(
					filename + '.ts',
					safeHTML ? `${code}\ntype SafeHTML = ${SAFE_HTML_TYPE};\n` : code,
				);
				try {
					schema = resolveContract(name);
				} catch (resolvedError) {
					throw new Error(e.message + ' ' + (resolvedError as Error).message);
				}
			}
			result[name === 'Props' ? 'props' : 'server'] = schema;
			validateContract(name, schema);
		} catch (e) {
			report(e, n);
		}
	}
	fm.prefix += 'declare const props: Props; declare const server: Server;\n';
	fm.prefix += `declare const xph: { slots: { render(name: string, args?: unknown[]): string }; self: (props: Props & { slot?: string }) => JSX.Element };\n`;
	return fm;
}

/** Whether the frontmatter imports something by this name. */
function imports(sf: ts.SourceFile, name: string) {
	return sf.statements.some((n) => {
		if (!ts.isImportDeclaration(n)) return false;
		const { name: main, namedBindings } = n.importClause ?? {};
		return (
			main?.text === name ||
			(!!namedBindings &&
				(ts.isNamedImports(namedBindings)
					? namedBindings.elements.some((binding) => binding.name.text === name)
					: namedBindings.name.text === name))
		);
	});
}

/** `<Fragment>` is built in unless the component binds that name itself. */
export function isFragment(ctx: CompileContext, fm: Frontmatter, name: string) {
	return name === 'Fragment' && !ctx.result.imports[name] && !fm.constantNames.includes(name);
}

function validateContract(name: 'Props' | 'Server', schema: Contract) {
	if (schema.kind !== 'object') throw new Error(`${name} must be an object contract.`);
	if (name === 'Props' && hasFunction(schema))
		throw new Error('Functions are supported only as top-level Server methods.');
	if (schema.index && hasFunction(schema.index.value))
		throw new Error('Functions are supported only as top-level Server methods.');
	if (name === 'Server')
		for (const field of Object.values(schema.fields))
			if (field.type.kind === 'function' ? field.optional : hasFunction(field.type))
				throw new Error('Server methods must be required top-level fields.');
}

async function analyzeImport(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	uses: BindingUses,
	execute: (text: string, node: ts.Node) => void,
	needsRuntime: (reason: string) => void,
) {
	const specifier = (n.moduleSpecifier as ts.StringLiteral).text;
	const directory = dirname(ctx.filename);
	const path = withoutAlias(specifier, directory);
	const clause = n.importClause;
	const typeOnly = clause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
	const { root = process.cwd() } = ctx.options;
	// Where the alias says, if the file is missing.
	const missing = aliasTargets(path, directory)[0];
	// Also while the package is missing: installing it is what fixes the import.
	if (clause && (!typeOnly || path.endsWith('.xph')) && isBare(path)) watchPackages(ctx);
	const packaged =
		clause && !clause.name
			? undefined
			: packageComponent(path, directory, root, missing !== undefined);
	if (packaged || path.endsWith('.xph')) {
		if (packaged) watchPackages(ctx);
		const name = clause?.name?.text;
		if (!name || clause?.namedBindings)
			throw new Error('Component imports require a default binding.');
		const file = resolve(directory, missing ?? path);
		const real = realComponent(file, directory, resolve(root));
		const component = packaged ?? (real === file ? (missing ?? path) : real);
		const signature = bindComponent(ctx, fm, n, sf, name, component);
		fm.prefix += typeOnly
			? `declare function ${name}${signature}\n`
			: declareComponent(ctx, fm, name, signature);
		if (typeOnly && tagMembers(ctx, fm, name).length)
			throw new Error(
				`<${name}> cannot be rendered because it was imported using 'import type'. Remove "type".`,
			);
	} else if (path.endsWith('.svg')) {
		const name = clause?.name?.text;
		if (!name || clause?.namedBindings || typeOnly)
			throw new Error('SVG imports require a default binding.');
		fm.svgImports.set(name, await readSvg(resolve(directory, path)));
		fm.prefix += `declare function ${name}(props: { [name: string]: unknown }): JSX.Element;\n`;
	} else if (isStylesheet(path)) {
		if (isCSSModule(path) && !isRemote(path)) return analyzeCSSModule(ctx, fm, n, sf, path);
		if (clause)
			throw new Error(
				'CSS imports must use side-effect syntax: import "./styles.css"; Only a CSS module, such as "./styles.module.css", exports its classes.',
			);
		fm.cssImports.push({ path });
	} else if (!typeOnly && clause && analyzeIndex(ctx, fm, n, sf, uses, root)) {
		return;
	} else if (!typeOnly && (await analyzeIsland(ctx, fm, n, path, uses))) {
		// A component used only in a type is checked, but not run.
		declareTypes(fm, n, sf, (name) => uses.type(name) && !fm.islands.has(name));
		return;
	} else {
		const bindings = clause?.namedBindings;
		const names: string[] = [];
		if (!typeOnly) {
			if (clause?.name) names.push(clause.name.text);
			if (bindings && ts.isNamespaceImport(bindings)) names.push(bindings.name.text);
			if (bindings && ts.isNamedImports(bindings))
				for (const binding of bindings.elements)
					if (!binding.isTypeOnly) names.push(binding.name.text);
		}
		fm.constantNames.push(...names);
		for (const name of names) fm.valueImports.set(name, specifier);
		// Type-only imports stay in the literal tier; a side-effect import runs too.
		if (names.length || !clause) needsRuntime(`import '${specifier}'`);
		execute(n.getText(sf), n);
	}
}

/** Rebuild the component when packages are installed or updated. */
function watchPackages(ctx: CompileContext) {
	const inputs = (ctx.result.inputs ??= []);
	for (const file of packageInputs(ctx.filename)) if (!inputs.includes(file)) inputs.push(file);
}

/** Bind a tag to the component in `file`, and return the parameters and result of its function. */
function bindComponent(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	name: string,
	file: string,
): string {
	ctx.result.imports[name] = file;
	(ctx.result.importSpans ??= {})[name] = {
		start: fm.start + n.getStart(sf),
		end: fm.start + n.end,
	};
	const target = ctx.options.components?.[name];
	const propsType = target ? typeScriptType(target.props, SAFE_HTML_NAME) : '{}';
	const acceptsClass = target?.props.kind === 'object' && target.props.fields.class;
	const directiveProps = acceptsClass
		? `(${propsType} | (Omit<${propsType}, 'class'> & { class?: string; 'class:list': unknown })) & { 'class:list'?: unknown }`
		: propsType;
	// The callback of shared server code gets what its server block returns.
	if (isShared(file))
		fm.prefix += `declare function ${sharedCallback(name)}(callback: (server: ${target?.server ? typeScriptType(target.server, SAFE_HTML_NAME) : 'any'}) => unknown): unknown;\n`;
	return `(props: (${directiveProps}) & { slot?: string }): JSX.Element;`;
}

/**
 * Declare the function of a component. Shared server code also has what its server block returns,
 * for `App.name()`. The interface has a name of its own, as the frontmatter can declare a type
 * `App`; messages leave out its prefix.
 */
function declareComponent(ctx: CompileContext, fm: Frontmatter, name: string, signature: string) {
	const { props, server } = ctx.options.components?.[name] ?? {};
	if (server?.kind !== 'object') return `declare function ${name}${signature}\n`;
	fm.sharedImports.set(name, {
		name: `__xph_import_${fm.sharedImports.size}`,
		tag: name,
		contract: server,
		required:
			props?.kind === 'object'
				? Object.keys(props.fields).filter((key) => !props.fields[key].optional)
				: [],
	});
	const members = typeScriptType(server, SAFE_HTML_NAME).slice(1);
	const type = INTERNAL_PREFIX + name;
	return `interface ${type} { ${signature}${members}\ndeclare const ${name}: ${type};\n`;
}

/** The members that a template renders of an import: `.Item` for `<Menu.Item>`, or none for `<Menu>`. */
function tagMembers(ctx: CompileContext, fm: Frontmatter, name: string): string[] {
	const template = ctx.source.slice(fm.start + fm.code.length);
	const tag = new RegExp(`<${name.replaceAll('$', '\\$')}((?:\\.[\\w$]+)*)(?=[\\s/>])`, 'g');
	return [...new Set([...template.matchAll(tag)].map(([, members]) => members))];
}

/**
 * An import of components from an index file, such as `import { Button } from 'ui'`. What else it
 * imports stays a value or a type. Returns false when it imports no component.
 */
function analyzeIndex(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	uses: BindingUses,
	root: string,
): boolean {
	const specifier = (n.moduleSpecifier as ts.StringLiteral).text;
	const { name: main, namedBindings } = n.importClause!;
	const named =
		namedBindings && ts.isNamedImports(namedBindings)
			? namedBindings.elements.filter((binding) => !binding.isTypeOnly)
			: [];
	const bindings = [
		...(main ? [{ name: main.text, exported: 'default' }] : []),
		...named.map((binding) => ({
			name: binding.name.text,
			exported: (binding.propertyName ?? binding.name).text,
		})),
	];
	const namespace =
		namedBindings && ts.isNamespaceImport(namedBindings) ? namedBindings.name.text : undefined;
	// Only capitalized names can be tags, and any with a member: `<ui.Button>`.
	const isTag = (name: string, member = '') => !!member || /^[A-Z]/.test(name);
	const names = [...(namespace ? [namespace] : []), ...bindings.map(({ name }) => name)];
	if (!names.some((name) => isTag(name) || tagMembers(ctx, fm, name).some(Boolean))) return false;
	const index = resolveModule(specifier, dirname(ctx.filename), root).file;
	if (!index) return false;
	const read = new Set<string>();
	const find = (path: string[]) => exportedComponent(index, path, root, read);
	const components = new Map<string, string>();
	for (const { name, exported } of bindings) {
		// One that no tag uses yet is still no value.
		for (const member of new Set(['', ...tagMembers(ctx, fm, name)])) {
			const file = isTag(name, member) && find([exported, ...member.split('.').slice(1)]);
			if (file) components.set(name + member, file);
		}
	}
	if (namespace)
		for (const member of tagMembers(ctx, fm, namespace)) {
			const file = member && find(member.split('.').slice(1));
			if (file) components.set(namespace + member, file);
		}
	if (!components.size) return false;
	addInputs(ctx, read);
	if (isDependency(index)) watchPackages(ctx);

	const members: TagMembers = new Map();
	for (const [name, file] of components)
		addMember(members, name, bindComponent(ctx, fm, n, sf, name, file));
	declareMemberTypes(ctx, fm, n, sf, members, [
		...bindings,
		...(namespace ? [{ name: namespace, exported: undefined }] : []),
	]);
	if (namespace && members.has(namespace) && uses.value(namespace))
		throw new Error('Import components separately from values that the frontmatter uses.');

	// The import's types, and its other values.
	const types = new Set(
		namedBindings && ts.isNamedImports(namedBindings)
			? namedBindings.elements.filter((b) => b.isTypeOnly).map((b) => b.name.text)
			: [],
	);
	declareTypes(fm, n, sf, (name) => types.has(name));
	const values = bindings.filter(({ name }) => !members.has(name));
	if (values.length) {
		const names = new Set(values.map(({ name }) => name));
		const start = fm.prefix.length;
		declareTypes(fm, n, sf, (name) => names.has(name), 'import');
		fm.executable += fm.prefix.slice(start);
		for (const { name } of values) {
			fm.constantNames.push(name);
			fm.valueImports.set(name, specifier);
		}
		fm.runtime ??= `import '${specifier}'`;
	}
	return true;
}

/** The type that Vite and Astro give a CSS module. Every target can index it by a prop. */
const CLASSES = '{ readonly [name: string]: string }';

/** An import of a CSS module, whose classes are constants of the component. */
async function analyzeCSSModule(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	path: string,
) {
	const clause = n.importClause;
	if (clause?.phaseModifier !== undefined)
		throw new Error('CSS modules export their classes as values: import styles from "…";');
	const bindings = clause?.namedBindings;
	const wholes = [clause?.name, bindings && ts.isNamespaceImport(bindings) && bindings.name];
	const named = bindings && ts.isNamedImports(bindings) ? [...bindings.elements] : [];
	const bind = (name: string, value: unknown, type: string) => {
		fm.constantNames.push(name);
		fm.constants[name] = value;
		fm.executable += `const ${name} = ${JSON.stringify(value)};\n`;
		fm.prefix += `declare const ${name}: ${type};\n`;
	};
	let classes: Record<string, string> = {};
	try {
		// Only the names matter to discovery, which reads contracts.
		if (!ctx.options.contractsOnly) {
			const module = await readCSSModule(ctx, path, fm.start + n.getStart(sf));
			classes = module.classes ?? {};
			fm.cssImports.push({ path, sheets: module.sheets });
		}
	} catch (e) {
		// The classes are unknown, so that using them is no error of its own.
		const unknown = (name: string) => {
			bind(name, {}, CLASSES);
			fm.cssModules.set(name, false);
		};
		for (const name of wholes) if (name) unknown(name.text);
		for (const { name, propertyName } of named)
			if ((propertyName ?? name).text === 'default') unknown(name.text);
			else bind(name.text, '', 'string');
		throw new Error(`Asset: ${(e as Error).message}`, { cause: e });
	}
	for (const name of wholes)
		if (name) {
			bind(name.text, classes, CLASSES);
			fm.cssModules.set(name.text, true);
		}
	for (const binding of named) {
		const exported = (binding.propertyName ?? binding.name).text;
		if (exported === 'default') {
			bind(binding.name.text, classes, CLASSES);
			fm.cssModules.set(binding.name.text, true);
			continue;
		}
		if (!Object.hasOwn(classes, exported) && !ctx.options.contractsOnly)
			ctx.error(
				unknownClass(exported, classes),
				fm.start + binding.getStart(sf),
				fm.start + binding.end,
			);
		bind(binding.name.text, classes[exported] ?? '', 'string');
	}
}

const unknownClass = (name: string, classes: Record<string, string>) =>
	`The CSS module has no class "${name}". It has: ${Object.keys(classes).join(', ') || 'none'}.`;

/** Report classes that a component reads from a CSS module that has none of that name. */
export function checkClassNames(fm: Frontmatter, expressions: Expressions) {
	if (!fm.cssModules.size) return;
	const visit = (node: ts.Node) => {
		if (
			(ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
			ts.isIdentifier(node.expression) &&
			fm.cssModules.get(node.expression.text)
		) {
			const key = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
			const name = ts.isPropertyAccessExpression(node)
				? node.name.text
				: ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)
					? key.text
					: undefined;
			// Undefined for a parameter of the same name.
			const classes = name !== undefined && expressions.staticValue(node.expression)?.value;
			if (classes && !Object.hasOwn(classes, name!))
				expressions.diagnostics.push({
					message: unknownClass(name!, classes as Record<string, string>),
					severity: 'error',
					source: 'xph',
					...expressions.range(key),
				});
		}
		ts.forEachChild(node, visit);
	};
	visit(expressions.file);
}

/** The type of an island's element, whose component has these props. */
const ISLAND_PROPS = `type __XphIslandProps<P> = { slot?: string; 'client:load'?: boolean; 'client:idle'?: boolean | { timeout?: number }; 'client:visible'?: boolean | { rootMargin?: string }; 'client:media'?: boolean | string; 'client:only'?: boolean | string } & ({} extends P ? { publicClientData?: P } : { publicClientData: P });
// Props that take an element, but not just any object, nor data that shares some of its fields. Preact's children may be objects, and text.
type __XphHasElement<T> = true extends (T extends unknown ? 'type' | 'props' | 'key' extends keyof T ? true : false : never) ? true : false;
type __XphIsSlot<T> = unknown extends T ? false : __XphHasElement<T> extends false ? false : { type: any; props: any; key: any } extends T ? { __xph: 1 } extends T ? string extends T ? true : false : true : false;
type __XphSlotKeys<P> = { [K in keyof P]-?: __XphIsSlot<P[K]> extends true ? K : never }[keyof P];
type __XphSlots<P> = P extends unknown ? { props: P; slots: __XphSlotKeys<P> } : never;
// A slot can give these instead.
type __XphSlottedProps<P> = P extends unknown ? [__XphSlotKeys<P>] extends [never] ? P : Omit<P, __XphSlotKeys<P>> & Partial<Pick<P, __XphSlotKeys<P>>> : never;
type __XphComponentProps<C> = 0 extends 1 & C ? Record<string, any> : C extends (props: infer P, ...rest: any) => any ? P : C extends new (props: infer P, ...rest: any) => any ? P : Record<string, any>;
`;

/** Whether the component uses a name, other than as a tag. */
interface BindingUses {
	/** As a value, in the frontmatter or a template expression. */
	value(name: string): boolean;
	/** In a type of the frontmatter. */
	type(name: string): boolean;
}

function bindingUses(source: string, ast: TemplateRoot, sf: ts.SourceFile): BindingUses {
	const values = new Set<string>();
	const types = new Set<string>();
	const visit = (node: ts.Node, names: Set<string>) => {
		if (ts.isImportDeclaration(node)) return;
		const property = propertyName(node);
		// Tags are not values, nor are the names of attributes.
		if (ts.isJsxClosingElement(node)) return;
		if (ts.isIdentifier(node)) names.add(node.text);
		const isType =
			ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
		ts.forEachChild(node, (child) => {
			if (child !== property) visit(child, isType ? types : names);
		});
	};
	for (const statement of sf.statements) visit(statement, values);
	const expressions: string[] = [];
	const collect = (node: TemplateNode) => {
		// Without the braces of `{…}`.
		if (node.type === 'expression') expressions.push(source.slice(node.start + 1, node.end - 1));
		if (isTemplateElement(node))
			for (const { kind, name, value } of node.attributes)
				if (kind === 'shorthand') expressions.push(name);
				else if (kind === 'template-literal') expressions.push('`' + value + '`');
				else if (kind !== 'quoted' && kind !== 'empty') expressions.push(value);
		templateChildren(node).forEach(collect);
	};
	collect(ast);
	// Tags are not values.
	const code = expressions.join('\n').replace(/<\/?[\w$.]+/g, '<');
	/** The names that expressions use, without those in their strings and text. */
	let used: Set<string> | undefined;
	const usedNames = () => {
		const names = new Set<string>();
		for (const text of expressions) visit(ts.parse('/expression.tsx', `(${text}\n)`), names);
		return names;
	};
	return {
		value(name) {
			if (values.has(name)) return true;
			const text = name.replaceAll('$', '\\$');
			// Nor are the names in `a.name` and `{ name: 1 }`.
			const key = `(?<=[{,]\\s*)${text}\\s*:`;
			// Most names are not there at all, which needs no parser to tell.
			return (
				new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)(?!${key})${text}(?![\\w$])`).test(code) &&
				(used ??= usedNames()).has(name)
			);
		},
		type: (name) => types.has(name),
	};
}

/** The identifier in a node that names a property, and so refers to no binding. */
function propertyName(node: ts.Node): ts.Node | undefined {
	if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) return node.tagName;
	if (ts.isJsxAttribute(node)) return node.name;
	if (ts.isQualifiedName(node)) return node.right;
	if (ts.isBindingElement(node))
		return node.propertyName && ts.isIdentifier(node.propertyName) ? node.propertyName : undefined;
	if (
		ts.isPropertyAssignment(node) ||
		ts.isPropertyAccessExpression(node) ||
		ts.isMethodDeclaration(node) ||
		ts.isPropertySignatureDeclaration(node) ||
		ts.isMethodSignatureDeclaration(node)
	)
		return ts.isIdentifier(node.name) ? node.name : undefined;
}

/** Declare the bindings of an import that `wanted` picks, by default for use in types only. */
function declareTypes(
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	wanted: (name: string) => boolean,
	keyword: 'import type' | 'import' = 'import type',
) {
	const { name, namedBindings } = n.importClause ?? {};
	const copy = (from: ts.Node, to: ts.Node = from) => {
		const [start, end] = [from.getStart(sf), to.end];
		const generatedStart = fm.prefix.length;
		fm.prefix += sf.text.slice(start, end);
		fm.prefixMappings.push({
			generatedStart,
			generatedEnd: fm.prefix.length,
			sourceStart: fm.start + start,
			sourceEnd: fm.start + end,
		});
	};
	const statement = (bindings: () => void) => {
		fm.prefix += keyword + ' ';
		bindings();
		fm.prefix += ' from ';
		copy(n.moduleSpecifier);
		fm.prefix += ';\n';
	};
	if (name && wanted(name.text)) statement(() => copy(name));
	if (!namedBindings) return;
	if (ts.isNamespaceImport(namedBindings)) {
		if (wanted(namedBindings.name.text)) statement(() => copy(namedBindings));
		return;
	}
	const named = namedBindings.elements.filter((binding) => wanted(binding.name.text));
	if (named.length)
		statement(() => {
			fm.prefix += '{ ';
			for (const binding of named) {
				copy(binding.propertyName ?? binding.name, binding.name);
				fm.prefix += ', ';
			}
			fm.prefix += '}';
		});
}

/**
 * An import of another framework's component: a file of a configured renderer that the template
 * uses as a tag, or not at all. It is never run, unlike other value imports.
 */
async function analyzeIsland(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	specifier: string,
	uses: BindingUses,
): Promise<boolean> {
	const { renderers = [], root = process.cwd() } = ctx.options;
	const known = renderers.flatMap((renderer) => renderer.extensions);
	const path = islandPath(specifier, dirname(ctx.filename), known);
	if (!ISLAND_FILE.test(path) && !known.some((extension) => path.endsWith(extension))) return false;
	const clause = n.importClause;
	const named =
		clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
			? clause.namedBindings.elements.filter((binding) => !binding.isTypeOnly)
			: [];
	const namespace =
		clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)
			? clause.namedBindings.name.text
			: undefined;
	const bindings: { name: string; exported?: string }[] = [
		...(namespace ? [{ name: namespace }] : []),
		...(clause?.name ? [{ name: clause.name.text, exported: 'default' }] : []),
		...named.map((binding) => ({
			name: binding.name.text,
			exported: (binding.propertyName ?? binding.name).text,
		})),
	];
	const tags = bindings.flatMap(({ name, exported }) =>
		tagMembers(ctx, fm, name)
			.filter((members) => members || exported)
			.map((members) => ({
				binding: name,
				name: name + members,
				exported: ((exported ?? '') + members).replace(/^\./, ''),
			})),
	);
	const values = bindings.filter(
		({ name }) => !tags.some((tag) => tag.binding === name) && uses.value(name),
	);
	if (!tags.length) {
		// A module of helpers, or a component whose tag is not written yet.
		return bindings.length > 0 && !values.length && !namespace;
	}
	if (values.length)
		throw new Error('Import islands separately from values that the frontmatter uses.');
	const renderer = rendererFor(path, ctx.filename, renderers, resolve(root));
	if (!fm.islands.size) fm.prefix += ISLAND_PROPS;
	const members: TagMembers = new Map();
	for (const { name, exported } of tags) {
		const props = renderer.typed
			? `__XphComponentProps<typeof import(${JSON.stringify(path)}).${exported}>`
			: 'Record<string, any>';
		const slottedProps = renderer.typed ? `__XphSlots_${fm.islands.size}` : undefined;
		if (slottedProps) fm.prefix += `type ${slottedProps} = __XphSlots<${props}>;\n`;
		fm.islands.set(name, {
			name: islandName(path, exported, ctx.options.scopeId ?? 'component'),
			path,
			export: exported,
			renderer: renderer.name,
			slottedProps,
		});
		// Lowering reports other attributes, with a hint.
		const signature = `(props: __XphIslandProps<${renderer.typed ? `__XphSlottedProps<${props}>` : props}> & { [name: string]: unknown }): JSX.Element;`;
		addMember(members, name, signature);
	}
	for (const [name, member] of members) fm.prefix += `declare ${declareMember(name, member)}\n`;
	return true;
}

/** The components that a template uses of an import, by name: `Menu`, and in it `Item`. */
type TagMembers = Map<string, TagMember>;
interface TagMember {
	signature?: string;
	members: TagMembers;
	/** What it stands for, if it is no component but a type that the frontmatter uses. */
	alias?: string;
}

function addMember(members: TagMembers, name: string, signature: string) {
	const [first, ...rest] = name.split('.');
	if (!members.has(first)) members.set(first, { members: new Map() });
	let member = members.get(first)!;
	for (const part of rest) {
		if (!member.members.has(part)) member.members.set(part, { members: new Map() });
		member = member.members.get(part)!;
	}
	member.signature = signature;
}

/**
 * A component and its members as a function and a namespace of one name, which TypeScript merges.
 * Members are exported by another name, as theirs may be a reserved word such as `default`.
 */
function declareMember(
	name: string,
	{ signature, members }: TagMember,
	modifier = 'declare ',
): string {
	const inner = [...members].map(([member, of], i) => {
		if (of.alias) return `export import ${member} = ${of.alias};`;
		const local = `__xph_member_${i}`;
		return `${declareMember(local, of, '')} export { ${local} as ${member} };`;
	});
	return [
		...(signature ? [`function ${name}${signature}`] : []),
		...(inner.length ? [`namespace ${name} { ${inner.join(' ')} }`] : []),
	].join(` ${modifier}`);
}

/**
 * Declare the components of an index file, with the types that the frontmatter uses of the same
 * namespaces: `UI.Size` beside `<UI.Button>`.
 */
function declareMemberTypes(
	ctx: CompileContext,
	fm: Frontmatter,
	n: ts.ImportDeclaration,
	sf: ts.SourceFile,
	members: TagMembers,
	bindings: { name: string; exported?: string }[],
) {
	const module = `__xph_module_${n.getStart(sf)}`;
	const aliases: { alias: string; name: ts.Identifier }[] = [];
	for (const names of typePaths(sf)) {
		const path = names.map(({ text }) => text);
		const binding = bindings.find(({ name }) => name === path[0]);
		let member = binding && members.get(path[0]);
		for (let i = 1; member && i < path.length; i++) {
			const known: TagMember | undefined = member.members.get(path[i]);
			if (!known) {
				const from = binding!.exported ? [module, binding!.exported] : [module];
				const alias = [...from, ...path.slice(1, i + 1)].join('.');
				member.members.set(path[i], { members: new Map(), alias });
				aliases.push({ alias, name: names[i] });
			}
			member = known?.alias ? undefined : known;
		}
	}
	if (aliases.length) fm.prefix += `import * as ${module} from ${n.moduleSpecifier.getText(sf)};\n`;
	const start = fm.prefix.length;
	for (const [name, member] of members)
		fm.prefix +=
			member.signature && !member.members.size
				? declareComponent(ctx, fm, name, member.signature)
				: `declare ${declareMember(name, member)}\n`;
	// A type that the index file does not export is an error where the frontmatter uses it.
	const mappings = aliases.map(({ alias, name }) => {
		const generatedEnd = fm.prefix.indexOf(` = ${alias};`, start) + 3 + alias.length;
		return {
			generatedStart: generatedEnd - name.text.length,
			generatedEnd,
			sourceStart: fm.start + name.getStart(sf),
			sourceEnd: fm.start + name.end,
		};
	});
	fm.prefixMappings.push(...mappings.sort((a, b) => a.generatedStart - b.generatedStart));
}

/** The types of namespaces that a file uses, such as `UI` and `Size` for `UI.Size`. */
function typePaths(sf: ts.SourceFile): ts.Identifier[][] {
	const found: ts.Identifier[][] = [];
	const pathOf = (node: ts.Node): ts.Identifier[] | undefined => {
		if (ts.isIdentifier(node)) return [node];
		const [left, right] = ts.isQualifiedName(node)
			? [node.left, node.right]
			: ts.isPropertyAccessExpression(node)
				? [node.expression, node.name]
				: [];
		const path = left && pathOf(left);
		return path && right && ts.isIdentifier(right) ? [...path, right] : undefined;
	};
	const visit = (node: ts.Node) => {
		// `extends UI.Props` has an expression.
		const name = ts.isExpressionWithTypeArguments(node)
			? node.expression
			: ts.isQualifiedName(node)
				? node
				: undefined;
		const path = name && pathOf(name);
		if (path && path.length > 1) found.push(path);
		if (name !== node) ts.forEachChild(node, visit);
	};
	for (const statement of sf.statements) visit(statement);
	return found;
}

async function readSvg(file: string): Promise<SvgImport> {
	const svgSource = await readFile(file, 'utf8');
	const parsed = await parseTemplate(svgSource);
	const root = parsed.ast.children.find((node) => isTemplateElement(node) && node.name === 'svg');
	if (!root || !isTemplateElement(root) || parsed.diagnostics.some((d) => d.severity === 'error'))
		throw new Error('SVG imports require a valid <svg> root.');
	const attributes = root.attributes.map((a) => {
		if (a.kind !== 'quoted' && a.kind !== 'empty')
			throw new Error('SVG attributes must be static.');
		return {
			name: a.name,
			value: a.kind === 'empty' ? '' : decodeHTMLAttribute(a.value),
		};
	});
	const content = svgSource.slice(root.openingEnd, root.end).replace(/<\/svg\s*>\s*$/, '');
	return { attributes, content };
}
