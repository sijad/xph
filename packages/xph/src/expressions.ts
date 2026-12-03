import ts from 'typescript';
import { resolve } from 'node:path';
import { compilerHost, expressionProgram, isLibrary } from './typescript-host.js';
import type { Diagnostic, Mapping } from './types.js';
import { phpLiteral } from './contracts.js';
/** Thrown after its diagnostic has been recorded, so callers abort without reporting twice. */
export class ReportedError extends Error {}
export interface ExpressionInput {
	text: string;
	start: number;
}
export class Expressions {
	code: string;
	mappings: Mapping[] = [];
	diagnostics: Diagnostic[] = [];
	private getProgram: () => ts.Program;
	/** Project files the type checker read, once it has run. */
	files: () => string[];
	get checker(): ts.TypeChecker {
		return this.getProgram().getTypeChecker();
	}
	file: ts.SourceFile;
	nodes: ts.Expression[] = [];
	constantNamesUsed = new Set<string>();
	constants: Record<string, unknown> = {};
	foldConstants = false;
	jsxValue?: (node: ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment) => string;
	constantLiteral?: (name: string) => string;
	staticValues = new Map<string, { value: unknown }>();
	buildTimeValues = new Map<ts.CallExpression, { value: unknown }>();
	staticValue(n: ts.Expression): { value: unknown } | undefined {
		const known = (value: unknown) => ({ value });
		if (ts.isParenthesizedExpression(n)) return this.staticValue(n.expression);
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return known(n.text);
		if (ts.isNumericLiteral(n)) return known(Number(n.text));
		if (n.kind === ts.SyntaxKind.TrueKeyword) return known(true);
		if (n.kind === ts.SyntaxKind.FalseKeyword) return known(false);
		if (n.kind === ts.SyntaxKind.NullKeyword) return known(null);
		if (ts.isCallExpression(n)) return this.buildTimeValues.get(n);
		if (ts.isIdentifier(n)) {
			const declaration = this.bindingSymbol(n)?.valueDeclaration;
			if (declaration && ts.isParameter(declaration)) return;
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
			// null and undefined are one value at request time (§4); folding agrees.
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

	buildTimeCalls = new Map<ts.CallExpression, () => string>();
	constructor(
		prefix: string,
		inputs: ExpressionInput[],
		filename: string,
		prefixMappings: Mapping[] = [],
		protected serverMethods = new Set<string>(),
	) {
		this.mappings = [...prefixMappings];
		this.code = prefix + '\n';
		// Each expression gets its own function, so TypeScript's control-flow analysis of one
		// expression never walks back through every earlier expression (quadratic in size).
		for (const [i, input] of inputs.entries()) {
			this.code += `function __xph${i}() { return (`;
			const start = this.code.length;
			this.code += input.text;
			this.mappings.push({
				generatedStart: start,
				generatedEnd: this.code.length,
				sourceStart: input.start,
				sourceEnd: input.start + input.text.length,
			});
			this.code += '); }\n';
		}
		const virtualName = filename + '.tsx';
		const options: ts.CompilerOptions = {
			strict: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			jsx: ts.JsxEmit.Preserve,
			noEmit: true,
			allowJs: true,
			allowImportingTsExtensions: true,
			skipLibCheck: true,
			types: [],
			lib: ['lib.es2022.d.ts'],
		};
		this.file = ts.createSourceFile(
			virtualName,
			this.code,
			options.target!,
			true,
			ts.ScriptKind.TSX,
		);
		const host = compilerHost(options),
			original = host.getSourceFile;
		host.getSourceFile = (name, languageVersion, ...rest) =>
			name === virtualName ? this.file : original(name, languageVersion, ...rest);
		let program: ts.Program | undefined;
		this.getProgram = () => (program ??= expressionProgram(this.file, options, host));
		this.files = () =>
			(program?.getSourceFiles() ?? [])
				.filter((source) => source !== this.file && !isLibrary(source.fileName))
				.map((source) => resolve(source.fileName));
		for (const statement of this.file.statements) {
			if (!ts.isFunctionDeclaration(statement) || !/^__xph\d+$/.test(statement.name?.text ?? ''))
				continue;
			const returned = statement.body?.statements[0];
			const value = returned && ts.isReturnStatement(returned) ? returned.expression : undefined;
			if (value) this.nodes.push(ts.isParenthesizedExpression(value) ? value.expression : value);
		}
		// Static templates have no user TypeScript to check. Create a program only
		// when user code needs diagnostics or emission asks for type information.
		// Imported modules provide types, but their diagnostics are not reported by
		// this virtual file. Avoid checking every dependency only to discard them.
		const checkedProgram = inputs.length || prefixMappings.length ? this.getProgram() : undefined;
		for (const d of checkedProgram
			? [
					...checkedProgram.getSyntacticDiagnostics(this.file),
					...checkedProgram.getSemanticDiagnostics(this.file),
				]
			: []) {
			if (d.file !== this.file) continue;
			const m = this.mappings.find(
				(m) => (d.start ?? 0) >= m.generatedStart && (d.start ?? 0) <= m.generatedEnd,
			);
			const diagnostic: Diagnostic = {
				message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
				severity: 'error',
				source: 'typescript',
				start: m ? m.sourceStart + d.start! - m.generatedStart : 0,
				end: m
					? Math.min(m.sourceEnd, m.sourceStart + d.start! - m.generatedStart + (d.length ?? 1))
					: 0,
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
			end: m ? Math.min(m.sourceEnd, m.sourceStart + node.end - m.generatedStart) : 0,
		};
	}
	fail(node: ts.Node, message: string): never {
		this.diagnostics.push({ message, severity: 'error', source: 'xph', ...this.range(node) });
		throw new ReportedError(message);
	}
	is(node: ts.Node, flag: ts.TypeFlags): boolean {
		const type = this.checker.getTypeAtLocation(node);
		return type.isUnion() ? type.types.every((t) => !!(t.flags & flag)) : !!(type.flags & flag);
	}

	/** The binding an identifier reads; in shorthand `{ name }`, the variable, not the property. */
	protected bindingSymbol(n: ts.Identifier): ts.Symbol | undefined {
		return ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
			? this.checker.getShorthandAssignmentValueSymbol(n.parent)
			: this.checker.getSymbolAtLocation(n);
	}

	// Rules shared by the PHP and Rust targets (spec §4): each target rejects what either one
	// cannot compile, with the same message.

	/** `a.name`: only objects, dictionaries, unions, `any`/`unknown` and array `.length`. */
	protected checkPropertyAccess(n: ts.PropertyAccessExpression) {
		const t = this.checker.getNonNullableType(this.checker.getTypeAtLocation(n.expression));
		if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return;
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
		if (typeof this.staticValue(n.argumentExpression)?.value === 'string') return;
		const t = this.checker.getNonNullableType(this.checker.getTypeAtLocation(n.expression));
		if (
			t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
			(!t.isUnion() &&
				(this.checker.isArrayType(t) ||
					this.checker.getIndexInfoOfType(t, ts.IndexKind.String) ||
					this.checker.getIndexInfoOfType(t, ts.IndexKind.Number)))
		)
			return;
		this.fail(n, 'Dynamic property access requires an array or dictionary.');
	}

	/** Array literals: no spreads or holes, and not tuples. */
	protected checkArrayLiteral(n: ts.ArrayLiteralExpression) {
		for (const element of n.elements)
			if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
				this.fail(element, 'Array spreads are unsupported.');
		if (this.checker.isTupleType(this.checker.getTypeAtLocation(n)))
			this.fail(n, 'Unsupported array literal.');
	}

	/** `xph.slots.render(name, args?)` with the request-time `xph` and no spreads. */
	protected isSlotRender(n: ts.CallExpression): boolean {
		const callee = n.expression;
		if (
			!(
				ts.isPropertyAccessExpression(callee) &&
				ts.isPropertyAccessExpression(callee.expression) &&
				ts.isIdentifier(callee.expression.expression) &&
				callee.expression.expression.text === 'xph' &&
				callee.expression.name.text === 'slots' &&
				callee.name.text === 'render'
			)
		)
			return false;
		const root = this.checker.getSymbolAtLocation(callee.expression.expression)?.valueDeclaration;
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
		const members = type.isUnion() ? type.types : [type];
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
		const literals = present.filter((t) => t.isStringLiteral());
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
				const item = (value as Record<string, unknown>)[property.getName()];
				if (item === undefined && property.flags & ts.SymbolFlags.Optional) continue;
				this.checkValue(item, checker.getTypeOfSymbolAtLocation(property, at), at);
			}
	}
	condition(node: ts.Expression): string {
		if (this.is(node, ts.TypeFlags.BooleanLike)) return this.emit(node);
		const code = this.emit(node);
		const constant = this.staticValue(node);
		const test = '\\Xph\\truthy(' + code + ')';
		if (constant) this.staticValues.set(test, { value: !!constant.value });
		return test;
	}
	styleType(type: ts.Type, node: ts.Node): void {
		const scalar =
			ts.TypeFlags.StringLike |
			ts.TypeFlags.NumberLike |
			ts.TypeFlags.Null |
			ts.TypeFlags.Undefined;
		const validValue = (value: ts.Type): boolean =>
			value.isUnion() ? value.types.every(validValue) : !!(value.flags & scalar);
		for (const part of type.isUnion() ? type.types : [type]) {
			if (validValue(part)) continue;
			if (
				!(part.flags & ts.TypeFlags.Object) ||
				this.checker.isArrayType(part) ||
				this.checker.isTupleType(part) ||
				part.getCallSignatures().length
			)
				this.fail(node, 'Style requires a string or CSS property object.');
			const values = [
				...part
					.getProperties()
					.map((property) => this.checker.getTypeOfSymbolAtLocation(property, node)),
				...this.checker.getIndexInfosOfType(part).map((index) => index.type),
			];
			if (!values.every(validValue))
				this.fail(node, 'Style properties require strings or numbers.');
		}
	}
	style(node: ts.Expression): string {
		this.styleType(this.checker.getTypeAtLocation(node), node);
		return this.emit(node);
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
		)
			this.fail(node, 'Only scalar values can be rendered as text or attributes.');
		return this.emit(node);
	}
	emit(n: ts.Expression): string {
		// Validate every operand before folding, including unreachable branches.
		const code = this.emitDynamic(n);
		if (!this.foldConstants) return code;
		const constant = this.staticValue(n);
		if (!constant) return code;
		if (typeof constant.value === 'number' && !Number.isFinite(constant.value)) return code;
		// Composite constants keep the established serialization diagnostics.
		if (typeof constant.value === 'object' && constant.value !== null) return code;
		const folded =
			constant.value === undefined
				? '\\Xph\\Undefined::value()'
				: typeof constant.value === 'number'
					? Object.is(constant.value, -0)
						? '(-0.0)'
						: `(float) ${phpLiteral(constant.value)}`
					: phpLiteral(constant.value);
		this.staticValues.set(folded, constant);
		return folded;
	}
	/** Values serialized by the compiler, including items of a known map input. */
	private serializedValues(node: ts.Expression, seen = new Set<ts.Node>()): unknown[] | undefined {
		if (!this.foldConstants || seen.has(node)) return;
		seen.add(node);
		const constant = this.staticValue(node);
		if (constant) return [constant.value];
		if (ts.isParenthesizedExpression(node)) return this.serializedValues(node.expression, seen);
		if (!ts.isIdentifier(node)) return;
		const parameter = this.checker.getSymbolAtLocation(node)?.valueDeclaration;
		if (!parameter || !ts.isParameter(parameter)) return;
		const arrow = parameter.parent;
		if (!ts.isArrowFunction(arrow) || arrow.parameters[0] !== parameter) return;
		const call = arrow.parent;
		if (
			!ts.isCallExpression(call) ||
			call.arguments[0] !== arrow ||
			!ts.isPropertyAccessExpression(call.expression) ||
			call.expression.name.text !== 'map'
		)
			return;
		// A PHP callback may accept an item by reference. Do not carry shape facts
		// across calls, even when its TypeScript contract describes a pure-looking value.
		const hasCall = (n: ts.Node): boolean =>
			ts.isCallExpression(n) || !!ts.forEachChild(n, hasCall);
		if (hasCall(arrow.body)) return;
		const inputs = this.serializedValues(call.expression.expression, seen);
		if (!inputs?.every(Array.isArray)) return;
		return inputs.flatMap((input) => input as unknown[]);
	}
	private requiredArrayKey(base: ts.Expression, key: string | number): boolean {
		while (ts.isParenthesizedExpression(base)) base = base.expression;
		if (ts.isObjectLiteralExpression(base)) {
			return (
				base.properties.every(
					(p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name),
				) &&
				base.properties.some(
					(p) =>
						ts.isPropertyAssignment(p) &&
						(ts.isIdentifier(p.name) ||
							ts.isStringLiteral(p.name) ||
							ts.isNumericLiteral(p.name)) &&
						p.name.text === String(key),
				)
			);
		}
		if (ts.isArrayLiteralExpression(base) && typeof key === 'number') {
			return (
				Number.isInteger(key) &&
				key >= 0 &&
				key < base.elements.length &&
				base.elements.every(
					(element) => !ts.isSpreadElement(element) && !ts.isOmittedExpression(element),
				)
			);
		}
		const values = this.serializedValues(base);
		return (
			!!values?.length &&
			values.every((value) => {
				if (value === null || typeof value !== 'object') return false;
				// Array serialization retains indexed elements, not JS's length property
				// or extra named properties. Object serialization retains enumerable keys.
				if (
					Array.isArray(value) &&
					(!Number.isInteger(Number(key)) ||
						Number(key) < 0 ||
						Number(key) >= value.length ||
						String(Number(key)) !== String(key))
				)
					return false;
				const property = Object.getOwnPropertyDescriptor(value, key);
				return !!property?.enumerable && 'value' in property;
			})
		);
	}
	protected emitDynamic(n: ts.Expression): string {
		if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
			if (this.jsxValue) return this.jsxValue(n);
			return this.fail(n, 'JSX values require a component prop.');
		}
		if (ts.isCallExpression(n) && this.isSlotRender(n)) {
			return (
				'\\Xph\\renderSlot($slot, ' +
				this.emit(n.arguments[0]) +
				(n.arguments[1] &&
				!(ts.isArrayLiteralExpression(n.arguments[1]) && !n.arguments[1].elements.length)
					? ', ' + this.emit(n.arguments[1])
					: '') +
				')'
			);
		}

		if (
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression) &&
			ts.isIdentifier(n.expression.expression) &&
			n.expression.expression.text === 'server'
		) {
			const root = this.checker.getSymbolAtLocation(n.expression.expression)?.valueDeclaration;
			if (!this.serverMethods.has(n.expression.name.text) || (root && ts.isParameter(root)))
				return this.fail(n, 'Only declared Server methods can be called.');
			if (
				ts.isOptionalChain(n) ||
				ts.isOptionalChain(n.expression) ||
				n.typeArguments?.length ||
				n.arguments.some(ts.isSpreadElement)
			)
				return this.fail(n, 'Server methods require direct calls with positional arguments.');
			const type = this.checker.getTypeAtLocation(n.expression);
			if (!type.getCallSignatures().length)
				return this.fail(n, 'Only declared Server methods can be called.');
			return (
				'(' +
				this.emit(n.expression) +
				')(' +
				n.arguments.map((argument) => this.emit(argument)).join(', ') +
				')'
			);
		}
		if (ts.isParenthesizedExpression(n)) return '(' + this.emit(n.expression) + ')';
		if (ts.isCallExpression(n)) {
			const evaluate = this.buildTimeCalls.get(n);
			if (evaluate) {
				const code = evaluate();
				const result = this.buildTimeValues.get(n);
				if (result) this.checkValue(result.value, this.checker.getTypeAtLocation(n), n);
				return code;
			}
		}
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return phpLiteral(n.text);
		if (ts.isNumericLiteral(n)) return '(float) ' + n.text;
		if (n.kind === ts.SyntaxKind.TrueKeyword) return 'true';
		if (n.kind === ts.SyntaxKind.FalseKeyword) return 'false';
		if (n.kind === ts.SyntaxKind.NullKeyword) return 'null';
		if (ts.isIdentifier(n)) {
			const symbol = this.bindingSymbol(n),
				declaration = symbol?.valueDeclaration;
			if (declaration && ts.isParameter(declaration)) return '$' + this.parameterName(declaration);
			if (n.text === 'undefined') return '\\Xph\\Undefined::value()';
			if (n.text === 'props' || n.text === 'server') return '$' + n.text;
			this.constantNamesUsed.add(n.text);
			if (Object.hasOwn(this.constants, n.text))
				this.checkValue(this.constants[n.text], this.checker.getTypeAtLocation(n), n);
			if (this.foldConstants && this.constantLiteral && Object.hasOwn(this.constants, n.text)) {
				try {
					return this.constantLiteral(n.text);
				} catch (e) {
					return this.fail(n, (e as Error).message);
				}
			}
			return '$constants[' + phpLiteral(n.text) + ']';
		}
		if (ts.isPropertyAccessExpression(n)) {
			this.checkPropertyAccess(n);
			if (!ts.isOptionalChain(n) && this.requiredArrayKey(n.expression, n.name.text)) {
				return '(' + this.emit(n.expression) + ')[' + phpLiteral(n.name.text) + ']';
			}
			if (
				n.name.text === 'length' &&
				this.checker.isArrayType(
					this.checker.getNonNullableType(this.checker.getTypeAtLocation(n.expression)),
				)
			)
				return '\\Xph\\length(' + this.emit(n.expression) + ')';
			return (
				'\\Xph\\get(' +
				this.emit(n.expression) +
				', ' +
				phpLiteral(n.name.text) +
				', ' +
				(ts.isOptionalChain(n) ? 'true' : 'false') +
				')'
			);
		}
		if (ts.isElementAccessExpression(n)) {
			this.checkElementAccess(n);
			const key = this.staticValue(n.argumentExpression)?.value;
			if (
				!ts.isOptionalChain(n) &&
				(typeof key === 'string' || (typeof key === 'number' && Number.isInteger(key))) &&
				this.requiredArrayKey(n.expression, key)
			) {
				return '(' + this.emit(n.expression) + ')[' + this.emit(n.argumentExpression) + ']';
			}
			return (
				'\\Xph\\get(' +
				this.emit(n.expression) +
				', ' +
				this.emit(n.argumentExpression) +
				', ' +
				(ts.isOptionalChain(n) ? 'true' : 'false') +
				')'
			);
		}
		if (ts.isArrayLiteralExpression(n)) {
			this.checkArrayLiteral(n);
			return '[' + n.elements.map((x) => this.emit(x as ts.Expression)).join(', ') + ']';
		}
		if (ts.isObjectLiteralExpression(n))
			return (
				'[' +
				n.properties
					.map((p) => {
						if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
							return phpLiteral(p.name.text) + ' => ' + this.emit(p.name);
						if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name))
							return this.fail(p, 'Only explicit object properties are supported.');
						return phpLiteral((p.name as ts.Identifier).text) + ' => ' + this.emit(p.initializer);
					})
					.join(', ') +
				']'
			);
		if (ts.isPrefixUnaryExpression(n)) {
			if (n.operator === ts.SyntaxKind.ExclamationToken)
				return '(!' + this.condition(n.operand) + ')';
			if (
				[ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken].includes(n.operator) &&
				this.is(n.operand, ts.TypeFlags.NumberLike)
			)
				return (
					'(' + (n.operator === ts.SyntaxKind.MinusToken ? '-' : '+') + this.emit(n.operand) + ')'
				);
			return this.fail(n, 'Unsupported unary operator.');
		}
		if (ts.isConditionalExpression(n))
			return (
				'(' +
				this.condition(n.condition) +
				' ? ' +
				this.emit(n.whenTrue) +
				' : ' +
				this.emit(n.whenFalse) +
				')'
			);
		if (ts.isBinaryExpression(n)) {
			const op = n.operatorToken.kind;
			let token = n.operatorToken.getText();
			if (op === ts.SyntaxKind.PlusToken) {
				if (this.is(n.left, ts.TypeFlags.StringLike) && this.is(n.right, ts.TypeFlags.StringLike))
					token = '.';
				else if (
					!(this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike))
				)
					return this.fail(n, 'Addition requires two numbers or two strings.');
			} else if (
				[
					ts.SyntaxKind.MinusToken,
					ts.SyntaxKind.AsteriskToken,
					ts.SyntaxKind.SlashToken,
					ts.SyntaxKind.AsteriskAsteriskToken,
					ts.SyntaxKind.LessThanToken,
					ts.SyntaxKind.GreaterThanToken,
					ts.SyntaxKind.LessThanEqualsToken,
					ts.SyntaxKind.GreaterThanEqualsToken,
				].includes(op)
			) {
				if (
					!(this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike))
				)
					return this.fail(n, 'This operator requires numeric operands.');
			} else if ([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(op)) {
				return (
					'\\Xph\\logical' +
					(op === ts.SyntaxKind.AmpersandAmpersandToken ? 'And' : 'Or') +
					'(' +
					this.emit(n.left) +
					', static fn() => ' +
					this.emit(n.right) +
					')'
				);
			} else if (
				[
					ts.SyntaxKind.EqualsEqualsEqualsToken,
					ts.SyntaxKind.ExclamationEqualsEqualsToken,
				].includes(op)
			) {
				if (
					!this.is(
						n.left,
						ts.TypeFlags.StringLike |
							ts.TypeFlags.NumberLike |
							ts.TypeFlags.BooleanLike |
							ts.TypeFlags.Null |
							ts.TypeFlags.Undefined,
					) ||
					!this.is(
						n.right,
						ts.TypeFlags.StringLike |
							ts.TypeFlags.NumberLike |
							ts.TypeFlags.BooleanLike |
							ts.TypeFlags.Null |
							ts.TypeFlags.Undefined,
					)
				)
					return this.fail(n, 'Strict comparisons support scalar values only.');
				return (
					'\\Xph\\strictEqual(' +
					this.emit(n.left) +
					', ' +
					this.emit(n.right) +
					')' +
					(op === ts.SyntaxKind.ExclamationEqualsEqualsToken ? ' === false' : '')
				);
			} else if (op !== ts.SyntaxKind.QuestionQuestionToken)
				return this.fail(n, 'Unsupported binary operator.');
			if (op === ts.SyntaxKind.QuestionQuestionToken)
				return (
					'\\Xph\\nullish(' + this.emit(n.left) + ', static fn() => ' + this.emit(n.right) + ')'
				);
			if (op === ts.SyntaxKind.SlashToken)
				return '\\Xph\\divide(' + this.emit(n.left) + ', ' + this.emit(n.right) + ')';
			const numeric =
				this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike);
			return (
				'(' +
				(numeric ? '(float) ' : '') +
				this.emit(n.left) +
				' ' +
				token +
				' ' +
				(numeric ? '(float) ' : '') +
				this.emit(n.right) +
				')'
			);
		}
		return this.fail(n, `Unsupported expression: ${ts.SyntaxKind[n.kind]}.`);
	}
}
