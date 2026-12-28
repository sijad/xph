import * as ts from '../ts.js';
import { phpLiteral } from '../contracts.js';
import { Expressions } from '../expressions.js';
import { serializable } from '../literal.js';

/** Template expressions as PHP, through the `\\Xph\\` runtime helpers for JavaScript semantics. */
export class PhpExpressions extends Expressions {
	/** Emitted code whose checked type is a string, which output can escape without the runtime helper. */
	readonly stringValues = new Set<string>();
	/** Generated code of number-typed expressions. */
	readonly numberValues = new Set<string>();
	override condition(node: ts.Expression): string {
		if (this.is(node, ts.TypeFlags.BooleanLike)) return this.emit(node);
		const code = this.emit(node);
		const constant = this.staticValue(node);
		const test = '\\Xph\\truthy(' + code + ')';
		if (constant) this.staticValues.set(test, { value: !!constant.value });
		return test;
	}
	override emit(n: ts.Expression): string {
		// Validate every operand before folding, including unreachable branches.
		const code = this.emitDynamic(n);
		if (this.is(n, ts.TypeFlags.StringLike)) this.stringValues.add(code);
		else if (this.is(n, ts.TypeFlags.NumberLike)) this.numberValues.add(code);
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
		const parameter = this.checker.declaration(this.checker.getSymbolAtLocation(node));
		if (!parameter || !ts.isParameterDeclaration(parameter)) return;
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
	/** An argument of a server method, whose closure gets `null` for a missing value. */
	private argument(n: ts.Expression): string {
		const code = this.emit(n);
		if (code === '\\Xph\\Undefined::value()') return 'null';
		return this.maybeMissing(n) ? `\\Xph\\argument(${code})` : code;
	}
	/** Whether a value can be undefined, including array and record reads, whose types don't say so. */
	private maybeMissing(n: ts.Expression): boolean {
		const type = this.checker.getTypeAtLocation(n);
		const missing = ts.TypeFlags.Undefined | ts.TypeFlags.Any | ts.TypeFlags.Unknown;
		if (ts.members(type).some((t) => t.flags & missing)) return true;
		if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n))
			return this.maybeMissing(n.expression);
		if (ts.isConditionalExpression(n))
			return this.maybeMissing(n.whenTrue) || this.maybeMissing(n.whenFalse);
		if (
			ts.isBinaryExpression(n) &&
			[
				ts.SyntaxKind.QuestionQuestionToken,
				ts.SyntaxKind.BarBarToken,
				ts.SyntaxKind.AmpersandAmpersandToken,
			].includes(n.operatorToken.kind)
		)
			return this.maybeMissing(n.left) || this.maybeMissing(n.right);
		if (ts.isElementAccessExpression(n)) return true;
		return ts.isPropertyAccessExpression(n) && !this.checker.getSymbolAtLocation(n.name);
	}
	private emitDynamic(n: ts.Expression): string {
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

		const json = ts.isCallExpression(n) ? this.jsonText(n) : undefined;
		if (json) return json;
		const map = this.mapCall(n);
		if (map) {
			const list = this.emit(map.list);
			const item = '$' + this.parameterName(map.item);
			const body = this.emit(map.body);
			if (!map.index) return `array_map(fn(${item}) => ${body}, ${list})`;
			const index = '$' + this.parameterName(map.index);
			const items = '$__xph_items_' + n.getStart();
			return `array_map(fn(${item}, ${index}) => ${body}, ${items} = ${list}, array_keys(${items}))`;
		}
		const method = ts.isCallExpression(n) ? this.serverMethod(n) : undefined;
		if (method && ts.isCallExpression(n)) {
			const base = '$' + (method.shared?.name ?? 'server');
			const args = n.arguments.map((argument) => this.argument(argument)).join(', ');
			return ts.isPropertyAccessExpression(n.expression) && !method.shared
				? `(${this.emit(n.expression)})(${args})`
				: `(${base}[${phpLiteral(method.name)}])(${args})`;
		}
		if (ts.isParenthesizedExpression(n)) return '(' + this.emit(n.expression) + ')';
		if (ts.isAsExpression(n)) return this.emit(this.marked(n));
		if (ts.isCallExpression(n)) {
			const evaluate = this.buildTimeCalls.get(n);
			if (evaluate) {
				evaluate();
				const { value } = this.buildTimeValues.get(n)!;
				this.checkValue(value, this.checker.getTypeAtLocation(n), n);
				return phpLiteral(value);
			}
		}
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return phpLiteral(n.text);
		if (ts.isTemplateExpression(n))
			return (
				'(' +
				this.templateParts(n)
					.map((part) =>
						typeof part === 'string'
							? phpLiteral(part)
							: this.is(part, ts.TypeFlags.StringLike)
								? this.emit(part)
								: '\\Xph\\raw(' + this.emit(part) + ')',
					)
					.join(' . ') +
				')'
			);
		if (ts.isNumericLiteral(n)) return '(float) ' + n.text;
		if (n.kind === ts.SyntaxKind.TrueKeyword) return 'true';
		if (n.kind === ts.SyntaxKind.FalseKeyword) return 'false';
		if (n.kind === ts.SyntaxKind.NullKeyword) return 'null';
		if (ts.isIdentifier(n)) {
			const shared = this.sharedBinding(n);
			if (shared && !shared.key) return '$' + shared.name;
			if (shared?.key) {
				const key = phpLiteral(shared.key);
				return `($${shared.name}[${key}] ?? \\Xph\\get($${shared.name}, ${key}, false))`;
			}
			const symbol = this.bindingSymbol(n),
				declaration = this.checker.declaration(symbol);
			if (declaration && ts.isParameterDeclaration(declaration))
				return '$' + this.parameterName(declaration);
			if (n.text === 'undefined') return '\\Xph\\Undefined::value()';
			if (n.text === 'props' || n.text === 'server') return '$' + n.text;
			this.constantNamesUsed.add(n.text);
			if (Object.hasOwn(this.constants, n.text))
				this.checkValue(this.constants[n.text], this.checker.getTypeAtLocation(n), n);
			if (this.foldConstants && Object.hasOwn(this.constants, n.text)) {
				try {
					serializable(this.constants[n.text]);
					return phpLiteral(this.constants[n.text]);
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
			const base = this.emit(n.expression);
			const key = phpLiteral(n.name.text);
			// Inline the common case, a present non-null key on a variable; get() handles the rest
			// (missing keys, nullish bases, non-arrays) exactly as before.
			if (!ts.isOptionalChain(n) && /^\$\w+$/.test(base))
				return `(${base}[${key}] ?? \\Xph\\get(${base}, ${key}, false))`;
			return (
				'\\Xph\\get(' + base + ', ' + key + ', ' + (ts.isOptionalChain(n) ? 'true' : 'false') + ')'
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
						if (!ts.isPropertyAssignment(p))
							return this.fail(p, 'Only explicit object properties are supported.');
						return phpLiteral(this.propertyKey(p)) + ' => ' + this.emit(p.initializer);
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
				else if (!(
					this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike)
				))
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
				if (!(
					this.is(n.left, ts.TypeFlags.NumberLike) && this.is(n.right, ts.TypeFlags.NumberLike)
				))
					return this.fail(n, 'This operator requires numeric operands.');
				if (op === ts.SyntaxKind.AsteriskAsteriskToken)
					return '\\Xph\\pow(' + this.emit(n.left) + ', ' + this.emit(n.right) + ')';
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
		return this.unsupported(n);
	}
}
