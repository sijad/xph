import * as ts from './ts.js';
import { builtinOf, isStringify } from './builtins.js';
import { serializable } from './literal.js';
import { isSafeHTML } from './safe-html.js';
import { publicData, type PublicData } from './public-data.js';
import { dirname, resolve } from 'node:path';
import { expressionOptionsIn, type SharedExpressionPrograms } from './typescript-host.js';
import type { Contract, Diagnostic, Mapping } from './types.js';
/** Thrown after its diagnostic has been recorded, so callers abort without reporting twice. */
export class ReportedError extends Error {}
export interface ExpressionInput {
	text: string;
	start: number;
	/** A function that the expression is an argument of, which gives it a type. */
	wrap?: string;
	/** Parts of the expression that are arguments of such functions, in order: offsets in `text`. */
	wraps?: { start: number; end: number; wrap: string }[];
}

/** What an arrow callback returns: its expression body, or the value of a lone `return`. */
export function arrowResult(arrow: ts.ArrowFunction): ts.Expression | undefined {
	if (!ts.isBlock(arrow.body)) return arrow.body;
	const [statement, ...rest] = arrow.body.statements;
	return statement && !rest.length && ts.isReturnStatement(statement)
		? statement.expression
		: undefined;
}

/** What shared server code returned, in a local variable of the generated code. */
export interface SharedServer {
	/** The variable. */
	name: string;
	/** The tag, whose name the types are derived from. */
	tag: string;
	/** The shared file's `Server`. */
	contract: Contract;
}

/** Shared server code that templates can read by the name of its import, as `App.name()`. */
export interface SharedImport extends SharedServer {
	/** Props that only a tag can pass. */
	required: string[];
}

/** What the virtual TypeScript file's own names start with. */
export const INTERNAL_PREFIX = '__xph_';

/** The function that types the callback of shared server code, in the virtual TypeScript file. */
export const sharedCallback = (name: string) => `__xph_shared_${name.replaceAll('.', '$')}`;

/** The callback in a call of that function, or the expression itself. */
export const unwrapCallback = (n: ts.Expression): ts.Expression =>
	ts.isCallExpression(n) &&
	ts.isIdentifier(n.expression) &&
	n.expression.text.startsWith(sharedCallback(''))
		? (n.arguments[0] ?? n)
		: n;

export const NOT_A_METHOD = 'Only declared Server methods can be called.';

/** Whether a declaration is a callback's: a parameter, or a name taken out of one. */
export const isLocal = (declaration: ts.Node) =>
	ts.isParameterDeclaration(declaration) || ts.isBindingElement(declaration);

/**
 * Template expressions: type-checked together in one virtual TypeScript file, validated
 * against what every target supports, and emitted by a target's subclass.
 */
export abstract class Expressions {
	code: string;
	mappings: Mapping[] = [];
	diagnostics: Diagnostic[] = [];
	private getProgram: () => ts.Program;
	/** Project files the type checker read, once it has run. */
	files: () => string[];
	/** Let TypeScript forget the file and its types. */
	dispose: () => void;
	get checker(): ts.Checker {
		return this.getProgram().checker;
	}
	/** The virtual file, parsed when it is first needed: a static template never does. */
	get file(): ts.SourceFile {
		return (this.leased ??= ts.lease(this.name, this.code)).file;
	}
	private leased?: ts.Lease;
	private readonly name: string;
	nodes: ts.Expression[] = [];
	constantNamesUsed = new Set<string>();
	constants: Record<string, unknown> = {};
	/** The constants that hold the classes of a CSS module. */
	cssModules: ReadonlyMap<string, boolean> = new Map();
	foldConstants = false;
	jsxValue?: (node: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment) => string;
	/** Target code for the JSON text of data. */
	publicJSON?: (data: PublicData) => string;
	staticValues = new Map<string, { value: unknown }>();
	buildTimeValues = new Map<ts.CallExpression, { value: unknown }>();
	staticValue(n: ts.Expression): { value: unknown } | undefined {
		const known = (value: unknown) => ({ value });
		if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n))
			return this.staticValue(n.expression);
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return known(n.text);
		if (ts.isTemplateExpression(n)) {
			let text = n.head.text;
			for (const span of n.templateSpans) {
				const part = this.staticValue(span.expression);
				if (typeof part?.value !== 'string' && typeof part?.value !== 'number') return;
				text += String(part.value) + span.literal.text;
			}
			return known(text);
		}
		if (ts.isNumericLiteral(n)) return known(Number(n.text));
		if (n.kind === ts.SyntaxKind.TrueKeyword) return known(true);
		if (n.kind === ts.SyntaxKind.FalseKeyword) return known(false);
		if (n.kind === ts.SyntaxKind.NullKeyword) return known(null);
		if (ts.isCallExpression(n)) return this.buildTimeValues.get(n) ?? this.jsonConstant(n);
		if (ts.isIdentifier(n)) {
			const declaration = this.checker.declaration(this.bindingSymbol(n));
			if (declaration && isLocal(declaration)) return;
			if (n.text === 'undefined') return known(undefined);
			if (Object.hasOwn(this.constants, n.text)) return known(this.constants[n.text]);
			return;
		}
		if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
			const base = this.staticValue(n.expression);
			const key = ts.isPropertyAccessExpression(n)
				? known(n.name.text)
				: this.staticValue(n.argumentExpression);
			if (!base || !key) return;
			if (base.value == null) return ts.isOptionalChain(n) ? known(undefined) : undefined;
			if (typeof base.value !== 'object' || base.value === null) return;
			if (typeof key.value !== 'string' && typeof key.value !== 'number') return;
			const descriptor = Object.getOwnPropertyDescriptor(base.value, key.value);
			if (!descriptor) return known(undefined);
			return 'value' in descriptor ? known(descriptor.value) : undefined;
		}
		if (ts.isArrayLiteralExpression(n)) {
			const items = n.elements.map((item) => this.staticValue(item as ts.Expression));
			return items.every((item) => item !== undefined)
				? known(items.map((item) => item!.value))
				: undefined;
		}
		if (ts.isPrefixUnaryExpression(n)) {
			const value = this.staticValue(n.operand);
			if (!value) return;
			if (n.operator === ts.SyntaxKind.ExclamationToken) return known(!value.value);
			if (typeof value.value !== 'number') return;
			if (n.operator === ts.SyntaxKind.MinusToken) return known(-value.value);
			if (n.operator === ts.SyntaxKind.PlusToken) return known(value.value);
		}
		if (ts.isConditionalExpression(n)) {
			const condition = this.staticValue(n.condition);
			return condition ? this.staticValue(condition.value ? n.whenTrue : n.whenFalse) : undefined;
		}
		if (ts.isBinaryExpression(n)) {
			const left = this.staticValue(n.left);
			if (!left) return;
			const op = n.operatorToken.kind;
			if (op === ts.SyntaxKind.QuestionQuestionToken)
				return left.value == null ? this.staticValue(n.right) : left;
			if (op === ts.SyntaxKind.AmpersandAmpersandToken)
				return left.value ? this.staticValue(n.right) : left;
			if (op === ts.SyntaxKind.BarBarToken) return left.value ? left : this.staticValue(n.right);
			const right = this.staticValue(n.right);
			if (!right) return;
			const a = left.value,
				b = right.value;
			// null and undefined are one value at request time; folding agrees.
			const same = a === b || (a == null && b == null);
			if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) return known(same);
			if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return known(!same);
			if (op === ts.SyntaxKind.PlusToken && typeof a === 'string' && typeof b === 'string')
				return known(a + b);
			if (typeof a !== 'number' || typeof b !== 'number') return;
			switch (op) {
				case ts.SyntaxKind.PlusToken:
					return known(a + b);
				case ts.SyntaxKind.MinusToken:
					return known(a - b);
				case ts.SyntaxKind.AsteriskToken:
					return known(a * b);
				case ts.SyntaxKind.SlashToken:
					return known(a / b);
				case ts.SyntaxKind.AsteriskAsteriskToken:
					return known(a ** b);
				case ts.SyntaxKind.LessThanToken:
					return known(a < b);
				case ts.SyntaxKind.GreaterThanToken:
					return known(a > b);
				case ts.SyntaxKind.LessThanEqualsToken:
					return known(a <= b);
				case ts.SyntaxKind.GreaterThanEqualsToken:
					return known(a >= b);
			}
		}
	}

	/** Run a build-time call on first emission; its value lands in `buildTimeValues`. */
	buildTimeCalls = new Map<ts.CallExpression, () => void>();
	constructor(
		prefix: string,
		inputs: ExpressionInput[],
		filename: string,
		prefixMappings: Mapping[] = [],
		protected serverMethods = new Set<string>(),
		/** The build's shared program; without one, the component gets its own program. */
		shared?: SharedExpressionPrograms,
	) {
		this.mappings = [...prefixMappings];
		this.code = prefix + '\n';
		// Each expression gets its own function, so TypeScript's control-flow analysis of one
		// expression never walks back through every earlier expression (quadratic in size).
		for (const [i, input] of inputs.entries()) {
			this.code += `function __xph${i}() { return ${input.wrap ?? ''}(`;
			const copy = (from: number, to: number) => {
				const generatedStart = this.code.length;
				this.code += input.text.slice(from, to);
				this.mappings.push({
					generatedStart,
					generatedEnd: this.code.length,
					sourceStart: input.start + from,
					sourceEnd: input.start + to,
				});
			};
			// Callbacks can hold others, so a wrapper's end may come after the next one's start.
			const inserts = (input.wraps ?? [])
				.flatMap(({ start, end, wrap }) => [
					{ at: start, text: wrap + '(' },
					{ at: end, text: ')' },
				])
				.sort((a, b) => a.at - b.at);
			let copied = 0;
			for (const { at, text } of inserts) {
				copy(copied, at);
				this.code += text;
				copied = at;
			}
			copy(copied, input.text.length);
			this.code += '); }\n';
		}
		const name = (this.name = ts.typescriptName(filename + '.tsx'));
		this.checked = !!(inputs.length || prefixMappings.length);
		if (this.checked) {
			// A program shares the nodes of a file that is held before the program is created.
			void this.file;
			shared?.add(name, this.code);
		}
		let program: ts.Program | undefined;
		let own: ts.Program | undefined;
		this.getProgram = () => {
			if (!program) void this.file;
			return (program ??=
				shared?.program(name) ??
				(own = ts.createProgram(new Map([[name, this.code]]), expressionOptionsIn(dirname(name)))));
		};
		this.files = () => {
			if (!own) return program ? shared!.files(name) : [];
			return ts.reachesFiles(this.file) ? own.imported.map((file) => resolve(file)) : [];
		};
		this.dispose = () => {
			this.leased?.release();
			own?.dispose();
		};
		if (!inputs.length) return;
		for (const statement of this.file.statements) {
			if (!ts.isFunctionDeclaration(statement) || !/^__xph\d+$/.test(statement.name?.text ?? ''))
				continue;
			const returned = statement.body?.statements[0];
			const value = returned && ts.isReturnStatement(returned) ? returned.expression : undefined;
			if (!value) continue;
			if (inputs[this.nodes.length].wrap && ts.isCallExpression(value))
				// Incomplete code in an editor may leave the call without its argument.
				this.nodes.push(value.arguments[0] ?? value);
			else this.nodes.push(ts.isParenthesizedExpression(value) ? value.expression : value);
		}
	}
	/** Whether a contract has no members to ask TypeScript about, as when it is not declared. */
	protected declaresNothing(contract: 'Props' | 'Server'): boolean {
		if (!this.checked) return true;
		const declarations = this.file.statements.filter(
			(n) => (n as ts.Statement & { name?: ts.Node }).name?.getText() === contract,
		);
		return (
			declarations.length === 1 &&
			ts.isInterfaceDeclaration(declarations[0]) &&
			!declarations[0].members.length &&
			!declarations[0].heritageClauses?.length &&
			!declarations[0].typeParameters?.length
		);
	}
	/** Whether the template or frontmatter has user TypeScript to check. */
	private checked: boolean;
	/**
	 * Report TypeScript's diagnostics for the virtual file. Separate from construction so a
	 * build can prepare every component before creating the program they share.
	 */
	typeCheck() {
		// Static templates have no user TypeScript to check. Create a program only
		// when user code needs diagnostics or emission asks for type information.
		// Imported modules provide types, but their diagnostics are not reported by
		// this virtual file. Avoid checking every dependency only to discard them.
		if (!this.checked) return;
		const { syntax, types } = this.getProgram().diagnostics(this.name);
		for (const d of [...syntax, ...types]) {
			const m = this.mappings.find((m) => d.pos >= m.generatedStart && d.pos <= m.generatedEnd);
			const diagnostic: Diagnostic = {
				message: ts.message(d).replaceAll(INTERNAL_PREFIX, ''),
				severity: 'error',
				source: 'typescript',
				code: `TS${d.code}`,
				start: m ? m.sourceStart + d.pos - m.generatedStart : 0,
				end: m ? this.sourceEnd(d.end, m) : 0,
			};
			// A component attribute's expression is checked as an input and again as a prop.
			if (
				!this.diagnostics.some(
					(other) =>
						other.start === diagnostic.start &&
						other.end === diagnostic.end &&
						other.message === diagnostic.message,
				)
			)
				this.diagnostics.push(diagnostic);
		}
	}
	parameterName(node: ts.ParameterDeclaration) {
		return '__xph_local_' + node.getStart();
	}
	/** The mapping containing a generated offset. Mappings are ascending and disjoint. */
	private mappingAt(offset: number): Mapping | undefined {
		let low = 0,
			high = this.mappings.length - 1;
		while (low <= high) {
			const middle = (low + high) >> 1;
			if (this.mappings[middle].generatedStart <= offset) low = middle + 1;
			else high = middle - 1;
		}
		const m = this.mappings[high];
		return m && offset <= m.generatedEnd ? m : undefined;
	}
	range(node: ts.Node) {
		const start = node.getStart();
		const m = this.mappingAt(start);
		return {
			start: m ? m.sourceStart + start - m.generatedStart : 0,
			end: m ? this.sourceEnd(node.end, m) : 0,
		};
	}
	/** The source offset of the end of what starts in the mapping `from`. */
	private sourceEnd(end: number, from: Mapping) {
		// An expression with a wrapped callback has several mappings.
		const m = this.mappingAt(end) ?? from;
		return Math.min(m.sourceEnd, m.sourceStart + end - m.generatedStart);
	}
	fail(node: ts.Node, message: string): never {
		this.diagnostics.push({ message, severity: 'error', source: 'xph', ...this.range(node) });
		throw new ReportedError(message);
	}
	/** Report an expression no target compiles, naming the function when it is a call. */
	unsupported(n: ts.Expression): never {
		if (!ts.isCallExpression(n))
			return this.fail(n, `Unsupported expression: ${ts.SyntaxKind[n.kind]}.`);
		const callee = n.expression;
		const name = ts.isIdentifier(callee)
			? callee.text
			: ts.isPropertyAccessExpression(callee)
				? // `Object.keys()`, but `.filter()` whatever it is called on.
					(ts.isIdentifier(callee.expression) && /^[A-Z]/.test(callee.expression.text)
						? callee.expression.text
						: '') +
					'.' +
					callee.name.text
				: 'function';
		return this.fail(n, `Unsupported call: ${name}().`);
	}
	is(node: ts.Node, flag: ts.TypeFlags): boolean {
		const type = this.checker.getTypeAtLocation(node);
		return ts.members(type).every((t) => !!(t.flags & flag));
	}

	/** The binding an identifier reads; in shorthand `{ name }`, the variable, not the property. */
	protected bindingSymbol(n: ts.Identifier): ts.Symbol | undefined {
		return ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
			? this.checker.getShorthandAssignmentValueSymbol(n.parent)
			: this.checker.getSymbolAtLocation(n);
	}

	// Rules shared by all targets: each rejects what another one cannot compile, with the
	// same message.

	/** Languages have different members on their dates and maps, so templates can read none. */
	private checkBuiltin(n: ts.Expression, base: ts.Type) {
		if (ts.members(base).some((part) => builtinOf(this.checker, part)))
			this.fail(n, 'Templates can only pass a Date or Map on, to components and islands.');
	}

	/** The parameters that hold what shared server code returned; lowering adds them. */
	readonly shared = new Map<ts.Node, SharedServer>();

	/** Imports of shared server code, by name. */
	sharedImports = new Map<string, SharedImport>();
	/** Those that the template reads without a callback. */
	readonly sharedImportsUsed = new Map<string, { start: number; end: number }>();

	/** The import of shared server code that an identifier names, unless it is a tag. */
	sharedImport(n: ts.Node): SharedImport | undefined {
		if (!ts.isIdentifier(n)) return;
		const found = this.sharedImports.get(n.text);
		if (
			!found ||
			!(ts.isPropertyAccessExpression(n.parent) || ts.isElementAccessExpression(n.parent)) ||
			n.parent.expression !== n
		)
			return;
		const declaration = this.checker.declaration(this.checker.getSymbolAtLocation(n));
		return declaration && isLocal(declaration) ? undefined : found;
	}

	/** The variables of the shared server code that an expression reads by import. */
	protected sharedImportsIn(node: ts.Node): string[] {
		const names = new Set<string>();
		const visit = (n: ts.Node) => {
			const found = this.sharedImport(n);
			if (found) names.add(found.name);
			ts.forEachChild(n, visit);
		};
		visit(node);
		return [...names];
	}

	/** The variables that markup needs as a function of its own, outside of the template. */
	markupParameters(node: ts.Node): string[] {
		const parameters: string[] = [];
		for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent)
			if (ts.isArrowFunction(parent))
				for (const parameter of parent.parameters) parameters.push(this.parameterName(parameter));
		return [...parameters, ...this.sharedImportsIn(node)];
	}

	private readImport(n: ts.Identifier, found: SharedImport): SharedServer {
		if (found.required.length)
			return this.fail(
				n,
				`${n.text} needs props (${found.required.join(', ')}): use <${n.text}> with a callback.`,
			);
		const { contract } = found;
		const access = n.parent as ts.PropertyAccessExpression | ts.ElementAccessExpression;
		const [at, key] = ts.isPropertyAccessExpression(access)
			? [access.name, access.name.text]
			: [access.argumentExpression, this.staticValue(access.argumentExpression)?.value];
		// TypeScript also knows the members of functions, such as `call`.
		if (
			typeof key === 'string' &&
			contract.kind === 'object' &&
			contract.index?.key !== 'string' &&
			!Object.hasOwn(contract.fields, key) &&
			this.checker.getPropertyOfType(this.checker.getTypeAtLocation(n), key)
		)
			return this.fail(at, `${n.text} has no '${key}' in its Server contract.`);
		if (!this.sharedImportsUsed.has(n.text)) this.sharedImportsUsed.set(n.text, this.range(n));
		return found;
	}

	/** The shared server code an identifier reads: all it returned, or the field `key` of it. */
	protected sharedBinding(n: ts.Identifier): (SharedServer & { key?: string }) | undefined {
		const imported = this.sharedImport(n);
		if (imported) return this.readImport(n, imported);
		const declaration = this.checker.declaration(this.bindingSymbol(n));
		if (!declaration) return;
		const whole = this.shared.get(declaration);
		if (whole || !ts.isBindingElement(declaration)) return whole;
		const shared = this.shared.get(declaration.parent.parent);
		return (
			shared && {
				...shared,
				key: ((declaration.propertyName ?? declaration.name) as ts.Identifier).text,
			}
		);
	}

	/**
	 * A call of a declared `Server` method: the component's own, as `server.price(1)`, or one of
	 * shared server code, as `price(1)`, `format.price(1)` or, by its import, `Format.price(1)`.
	 */
	protected serverMethod(
		n: ts.CallExpression,
	): { name: string; shared?: SharedServer } | undefined {
		const callee = n.expression;
		let shared: SharedServer | undefined;
		let name: string | undefined;
		if (ts.isIdentifier(callee)) {
			const binding = this.sharedBinding(callee);
			if (!binding?.key) return;
			shared = binding;
			name = binding.key;
		} else if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
			const binding = this.sharedBinding(callee.expression);
			if (binding?.key || (!binding && callee.expression.text !== 'server')) return;
			shared = binding;
			name = callee.name.text;
			if (!shared) {
				const root = this.checker.declaration(this.checker.getSymbolAtLocation(callee.expression));
				if (root && isLocal(root)) return this.fail(n, NOT_A_METHOD);
			}
		} else return;
		const fields = shared?.contract.kind === 'object' ? shared.contract.fields : {};
		if (
			shared
				? !Object.hasOwn(fields, name) || fields[name].type.kind !== 'function'
				: !this.serverMethods.has(name)
		)
			return this.fail(n, NOT_A_METHOD);
		if (
			ts.isOptionalChain(n) ||
			ts.isOptionalChain(callee) ||
			n.typeArguments?.length ||
			n.arguments.some(ts.isSpreadElement)
		)
			return this.fail(n, 'Server methods require direct calls with positional arguments.');
		return { name, shared };
	}

	/** `a.name`: only objects, dictionaries, unions, `any`/`unknown` and array `.length`. */
	protected checkPropertyAccess(n: ts.PropertyAccessExpression) {
		const t = ts.unbranded(
			this.checker.getNonNullableType(this.checker.getTypeAtLocation(n.expression)),
		);
		if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
		this.checkBuiltin(n, t);
		if (n.name.text === 'length') {
			if (t.flags & ts.TypeFlags.StringLike)
				this.fail(
					n,
					'String length is unsupported because PHP and JavaScript use different encodings.',
				);
			if (this.checker.isArrayType(t)) return;
		}
		const primitive =
			ts.TypeFlags.StringLike |
			ts.TypeFlags.NumberLike |
			ts.TypeFlags.BooleanLike |
			ts.TypeFlags.EnumLike;
		if (t.flags & primitive || this.checker.isArrayType(t) || this.checker.isTupleType(t))
			this.fail(n, 'Unsupported property access.');
	}

	/** `a[key]` with a key that is not a constant string needs an array or dictionary. */
	protected checkElementAccess(n: ts.ElementAccessExpression) {
		if (this.is(n.expression, ts.TypeFlags.StringLike))
			this.fail(n, 'String indexing is unsupported.');
		const t = this.checker.getNonNullableType(this.checker.getTypeAtLocation(n.expression));
		this.checkBuiltin(n, t);
		if (typeof this.staticValue(n.argumentExpression)?.value === 'string') return;
		if (
			t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
			(!t.isUnionType() &&
				(this.checker.isArrayType(t) ||
					this.checker.getIndexInfoOfType(t, ts.IndexKind.String) ||
					this.checker.getIndexInfoOfType(t, ts.IndexKind.Number)))
		)
			return;
		this.fail(n, 'Dynamic property access requires an array or dictionary.');
	}

	/**
	 * A template literal's non-empty text and its inserted expressions, in order. Only strings and
	 * numbers: JavaScript would insert `undefined` or `true`, which is never what a page wants.
	 */
	protected templateParts(n: ts.TemplateExpression): (string | ts.Expression)[] {
		const parts: (string | ts.Expression)[] = [n.head.text];
		for (const { expression, literal } of n.templateSpans) {
			if (!this.is(expression, ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike))
				this.fail(expression, 'Template literals can insert only strings and numbers.');
			parts.push(expression, literal.text);
		}
		return parts.filter((part) => part !== '');
	}

	/**
	 * The classes and conditions of an object literal in `class:list` with computed names. A struct
	 * would hold the written names first, and so change the order.
	 */
	computedClasses(n: ts.Expression): [string, ts.Expression][] | undefined {
		if (
			!ts.isObjectLiteralExpression(n) ||
			!n.properties.some((p) => ts.isPropertyAssignment(p) && ts.isComputedPropertyName(p.name))
		)
			return;
		return n.properties.map((p) => {
			if (ts.isPropertyAssignment(p)) return [this.propertyKey(p), p.initializer];
			if (ts.isShorthandPropertyAssignment(p)) return [p.name.text, p.name];
			return this.fail(p, 'Only explicit object properties are supported.');
		});
	}

	/** The name of an object literal's property: as written, or a constant such as `[styles.active]`. */
	protected propertyKey(p: ts.PropertyAssignment): string {
		if (!ts.isComputedPropertyName(p.name)) return (p.name as ts.Identifier).text;
		const { expression } = p.name;
		const key = this.staticValue(expression);
		if (typeof key?.value === 'string') return key.value;
		// A class that the module lacks, or a module that cannot be read, is reported already.
		if (
			key &&
			(ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) &&
			ts.isIdentifier(expression.expression) &&
			this.cssModules.has(expression.expression.text)
		)
			return '';
		return this.fail(p, 'Only explicit object properties are supported.');
	}

	/** Array literals: no spreads or holes, and not tuples. */
	protected checkArrayLiteral(n: ts.ArrayLiteralExpression) {
		for (const element of n.elements)
			if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
				this.fail(element, 'Array spreads are unsupported.');
		if (this.checker.isTupleType(this.checker.getTypeAtLocation(n)))
			this.fail(n, 'Unsupported array literal.');
	}

	/** `list.map((item, index) => body)`, whose callback every target turns into a loop. */
	mapCall(n: ts.Node):
		| {
				list: ts.Expression;
				item: ts.ParameterDeclaration;
				index?: ts.ParameterDeclaration;
				body: ts.Expression;
		  }
		| undefined {
		if (
			!ts.isCallExpression(n) ||
			!ts.isPropertyAccessExpression(n.expression) ||
			n.expression.name.text !== 'map' ||
			!this.checker.isArrayType(this.checker.getTypeAtLocation(n.expression.expression))
		)
			return;
		const [callback] = n.arguments;
		const body = callback && ts.isArrowFunction(callback) && arrowResult(callback);
		if (
			n.arguments.length !== 1 ||
			!body ||
			callback.parameters.length < 1 ||
			callback.parameters.length > 2 ||
			callback.parameters.some((p) => !ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
		)
			return this.fail(
				n,
				'map requires an arrow callback that only returns a value, with one or two identifier parameters.',
			);
		const [item, index] = callback.parameters;
		return { list: n.expression.expression, item, index, body };
	}

	private jsonCalls = new Map<ts.CallExpression, PublicData>();
	/** What `JSON.stringify(value)` writes, which is JavaScript's own and not a frontmatter `JSON`. */
	private jsonData(n: ts.CallExpression): PublicData | undefined {
		const known = this.jsonCalls.get(n);
		if (known || !isStringify(this.checker, n)) return known;
		const [value] = n.arguments;
		if (n.arguments.length !== 1 || ts.isSpreadElement(value))
			return this.fail(n, 'JSON.stringify takes one value in templates.');
		const data = publicData(this, value, 'stringify');
		this.jsonCalls.set(n, data);
		return data;
	}

	/** The code of a `JSON.stringify` call. */
	protected jsonText(n: ts.CallExpression): string | undefined {
		const data = this.jsonData(n);
		return data && this.publicJSON!(data);
	}

	/** The text of a `JSON.stringify` call whose value is known when compiling. */
	private jsonConstant(n: ts.CallExpression): { value: unknown } | undefined {
		const valueOf = (data: PublicData): unknown => {
			if (data.kind === 'object')
				return Object.fromEntries(data.entries.map(({ key, value }) => [key, valueOf(value)]));
			const constant = this.staticValue(data.node);
			// Also leaves out numbers that JSON lacks, which the runtimes write in their own way.
			serializable(constant?.value);
			return constant!.value;
		};
		const data = this.jsonData(n);
		if (!data) return;
		try {
			return { value: JSON.stringify(valueOf(data)) };
		} catch {
			return;
		}
	}

	/** `xph.slots.render(name, args?)` with the request-time `xph` and no spreads. */
	protected isSlotRender(n: ts.CallExpression): boolean {
		const callee = n.expression;
		if (!(
			ts.isPropertyAccessExpression(callee) &&
			ts.isPropertyAccessExpression(callee.expression) &&
			ts.isIdentifier(callee.expression.expression) &&
			callee.expression.expression.text === 'xph' &&
			callee.expression.name.text === 'slots' &&
			callee.name.text === 'render'
		))
			return false;
		const root = this.checker.declaration(
			this.checker.getSymbolAtLocation(callee.expression.expression),
		);
		if (
			!root ||
			!ts.isVariableDeclaration(root) ||
			root.initializer ||
			n.arguments.length < 1 ||
			n.arguments.length > 2 ||
			n.arguments.some(ts.isSpreadElement) ||
			n.typeArguments?.length ||
			ts.isOptionalChain(n) ||
			ts.isOptionalChain(callee) ||
			ts.isOptionalChain(callee.expression)
		)
			return this.fail(n, 'xph.slots.render requires a slot name and an optional argument array.');
		const list = n.arguments[1];
		if (list && ts.isArrayLiteralExpression(list))
			for (const item of list.elements)
				if (ts.isSpreadElement(item) || ts.isOmittedExpression(item))
					this.fail(item, 'Slot arguments cannot be spread.');
		return true;
	}

	/**
	 * A build-time value (a constant or a build-time call result) must fit the type the template
	 * uses it as, since the Rust target converts it to that type.
	 */
	protected checkValue(value: unknown, type: ts.Type, at: ts.Node): void {
		const { checker } = this;
		if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
		const members = ts.members(type);
		const nullable = members.some(
			(t) => t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void),
		);
		if (value === null || value === undefined) {
			if (!nullable) this.fail(at, 'A build-time value is missing.');
			return;
		}
		const present = members.filter(
			(t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
		);
		const literals = present.filter((t) => t.isStringLiteralType());
		if (literals.length && literals.length === present.length) {
			if (!literals.some((t) => (t as ts.StringLiteralType).value === value))
				this.fail(at, `Unexpected value ${String(value)}.`);
			return;
		}
		if (present.length !== 1) return;
		const t = present[0];
		if (checker.isArrayType(t)) {
			if (!Array.isArray(value)) this.fail(at, 'Expected an array build-time value.');
			const element = checker.getTypeArguments(t as ts.TypeReference)[0];
			for (const item of value as unknown[]) this.checkValue(item, element, at);
			return;
		}
		if (t.flags & ts.TypeFlags.Object && typeof value === 'object' && !t.getCallSignatures().length)
			for (const property of t.getProperties()) {
				const item = (value as Record<string, unknown>)[property.name];
				if (item === undefined && property.flags & ts.SymbolFlags.Optional) continue;
				this.checkValue(item, checker.getTypeOfSymbol(property), at);
			}
	}
	styleType(type: ts.Type, node: ts.Node): void {
		const scalar =
			ts.TypeFlags.StringLike |
			ts.TypeFlags.NumberLike |
			ts.TypeFlags.Null |
			ts.TypeFlags.Undefined;
		const validValue = (value: ts.Type): boolean =>
			value.isUnionType() ? value.getTypes().every(validValue) : !!(value.flags & scalar);
		for (const part of ts.members(type)) {
			if (validValue(part)) continue;
			if (
				!(part.flags & ts.TypeFlags.Object) ||
				this.checker.isArrayType(part) ||
				this.checker.isTupleType(part) ||
				part.getCallSignatures().length
			)
				this.fail(node, 'Style requires a string or CSS property object.');
			const values = [
				...this.checker.getTypesOfSymbols(part.getProperties()),
				...this.checker.getIndexInfosOfType(part).map((index) => index.valueType),
			];
			if (!values.every(validValue))
				this.fail(node, 'Style properties require strings or numbers.');
		}
	}
	/** The expression as target code, folding known constants when `foldConstants` is set. */
	abstract emit(n: ts.Expression): string;
	/** The expression as a target boolean, by JavaScript truthiness. */
	abstract condition(node: ts.Expression): string;
	style(node: ts.Expression): string {
		this.styleType(this.checker.getTypeAtLocation(node), node);
		return this.emit(node);
	}
	/** The string that `html as SafeHTML` marks, the only type assertion in templates. */
	protected marked(n: ts.AsExpression): ts.Expression {
		const { StringLike, Null, Undefined } = ts.TypeFlags;
		const type = this.checker.getTypeAtLocation(n);
		const present = ts.unbranded(this.checker.getNonNullableType(type));
		if (
			!isSafeHTML(this.checker, this.checker.getNonNullableType(type)) ||
			!(present.flags & StringLike) ||
			!this.is(n.expression, StringLike | Null | Undefined)
		)
			return this.fail(n, 'Templates can only assert that a string is SafeHTML.');
		const missing = (type: ts.Type) => ts.members(type).some((t) => t.flags & (Null | Undefined));
		if (missing(this.checker.getTypeAtLocation(n.expression)) && !missing(type))
			return this.fail(n, 'This string can be missing: use `as SafeHTML | undefined`.');
		return n.expression;
	}
	/**
	 * The types that a rendered value can come from. TypeScript reduces `SafeHTML | string` to
	 * `string`, so only the type of each source tells whether it is SafeHTML. A variable's own type
	 * is always one of them: a list can hold more than its literal, such as after `push()`.
	 */
	private sourceTypes(n: ts.Expression): ts.Type[] {
		return this.sources(n).flatMap((source) => {
			const own = this.checker.getTypeAtLocation(source);
			const map = ts.isIdentifier(source) && this.mapOfItem(source);
			if (!map) return [own];
			const items = this.sources(map.list).flatMap((list) => {
				if (ts.isArrayLiteralExpression(list))
					return list.elements.flatMap((item) => this.sourceTypes(item));
				const type = this.checker.getNonNullableType(this.checker.getTypeAtLocation(list));
				return this.checker.isArrayType(type)
					? [...this.checker.getTypeArguments(type as ts.TypeReference)]
					: [];
			});
			return [own, ...items];
		});
	}
	/** The `.map()` call whose callback has this identifier as its item. */
	private mapOfItem(n: ts.Identifier) {
		const declaration = this.checker.declaration(this.bindingSymbol(n));
		if (!declaration || !ts.isParameterDeclaration(declaration)) return;
		const map = this.mapCall(declaration.parent.parent);
		return map?.item === declaration ? map : undefined;
	}
	/** The operands and constants that an expression's value can come from. */
	private sources(n: ts.Expression): ts.Expression[] {
		if (ts.isParenthesizedExpression(n)) return this.sources(n.expression);
		if (ts.isConditionalExpression(n))
			return [...this.sources(n.whenTrue), ...this.sources(n.whenFalse)];
		if (ts.isBinaryExpression(n)) {
			const operator = n.operatorToken.kind;
			// What `&&` leaves of its left operand is falsy, which has no text to escape.
			if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return this.sources(n.right);
			if (
				operator === ts.SyntaxKind.BarBarToken ||
				operator === ts.SyntaxKind.QuestionQuestionToken
			)
				return [...this.sources(n.left), ...this.sources(n.right)];
		}
		if (ts.isIdentifier(n)) {
			const declaration = this.checker.declaration(this.bindingSymbol(n));
			// A constant with a declared type is what it says, such as text.
			if (
				declaration &&
				ts.isVariableDeclaration(declaration) &&
				ts.isIdentifier(declaration.name) &&
				declaration.initializer &&
				!declaration.type &&
				// Not in its own initializer, which would never end.
				declaration.getSourceFile() === n.getSourceFile() &&
				declaration.end <= n.getStart()
			)
				return [n, ...this.sources(declaration.initializer)];
		}
		return [n];
	}
	/** Whether an expression renders as HTML, without escaping: its type is SafeHTML. */
	isHTML(node: ts.Expression): boolean {
		const { Null, Undefined, Never } = ts.TypeFlags;
		const present = this.sourceTypes(node)
			.flatMap((type) => (type.isUnionType() ? type.getTypes() : [type]))
			// Those that render nothing are the same as HTML and as text.
			.filter(
				(t) =>
					!(t.flags & (Null | Undefined | Never)) &&
					!(t.isBooleanLiteralType() && !t.value) &&
					!(t.isStringLiteralType() && !t.value),
			);
		const html = present.filter((t) => isSafeHTML(this.checker, t));
		if (html.length && html.length < present.length)
			this.fail(
				node,
				'This can be SafeHTML or another type, which render differently. Use a condition or `||` to render each on its own.',
			);
		return !!html.length;
	}
	scalar(node: ts.Expression) {
		if (
			!this.is(
				node,
				ts.TypeFlags.StringLike |
					ts.TypeFlags.NumberLike |
					ts.TypeFlags.BooleanLike |
					ts.TypeFlags.Null |
					ts.TypeFlags.Undefined,
			)
		) {
			// An unsupported call, such as `.filter()` or `?.map()`, is the problem to report first.
			if (ts.isCallExpression(node)) this.emit(node);
			this.fail(node, 'Only scalar values can be rendered as text or attributes.');
		}
		return this.emit(node);
	}
}
