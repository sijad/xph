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

		if (
			ts.isCallExpression(n) &&
			ts.isPropertyAccessExpression(n.expression) &&
			ts.isIdentifier(n.expression.expression) &&
			n.expression.expression.text === 'server'
		) {
			const root = this.checker.declaration(
				this.checker.getSymbolAtLocation(n.expression.expression),
			);
			if (
				!this.serverMethods.has(n.expression.name.text) ||
				(root && ts.isParameterDeclaration(root))
			)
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
