import * as ts from '../ts.js';
import { Expressions } from '../expressions.js';
import { serializable } from '../literal.js';

/** A JavaScript literal of a build-time value. */
export function jsLiteral(value: unknown): string {
	if (typeof value === 'string') return JSON.stringify(value);
	if (Object.is(value, -0)) return '-0';
	if (Array.isArray(value)) return `[${value.map(jsLiteral).join(', ')}]`;
	if (typeof value === 'object' && value !== null)
		return `{${Object.entries(value)
			.map(([key, item]) => `[${JSON.stringify(key)}]: ${jsLiteral(item)}`)
			.join(', ')}}`;
	return String(value);
}

const SCALAR =
	ts.TypeFlags.StringLike |
	ts.TypeFlags.NumberLike |
	ts.TypeFlags.BooleanLike |
	ts.TypeFlags.Null |
	ts.TypeFlags.Undefined;
const K = ts.SyntaxKind;
const NUMERIC = new Set<ts.SyntaxKind>([
	K.MinusToken,
	K.AsteriskToken,
	K.SlashToken,
	K.AsteriskAsteriskToken,
	K.LessThanToken,
	K.GreaterThanToken,
	K.LessThanEqualsToken,
	K.GreaterThanEqualsToken,
]);
/** Property names that plain data has without declaring them. `length` is always an own property. */
const INHERITED = new Set(
	[Object, Array, String, Number, Boolean].flatMap(({ prototype }) =>
		Object.getOwnPropertyNames(prototype),
	),
);
INHERITED.delete('length');

/**
 * Template expressions as JavaScript. They already have JavaScript semantics; the `$` helpers
 * (see `runtime.ts`) cover where xph differs, such as `null` equalling `undefined`.
 */
export class JsExpressions extends Expressions {
	override condition(node: ts.Expression): string {
		return this.emit(node);
	}

	override emit(n: ts.Expression): string {
		// Validate every operand before folding, including unreachable branches.
		const code = this.emitDynamic(n);
		const constant = this.foldConstants ? this.staticValue(n) : undefined;
		if (!constant || (typeof constant.value === 'object' && constant.value !== null)) return code;
		const folded = jsLiteral(constant.value);
		this.staticValues.set(folded, constant);
		return folded;
	}

	private emitDynamic(n: ts.Expression): string {
		if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n))
			return this.jsxValue?.(n) ?? this.fail(n, 'JSX values require a component prop.');
		if (ts.isParenthesizedExpression(n)) return `(${this.emit(n.expression)})`;
		if (ts.isCallExpression(n)) return this.call(n);
		if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return jsLiteral(n.text);
		if (ts.isTemplateExpression(n))
			return `[${this.templateParts(n)
				.map((part) => (typeof part === 'string' ? jsLiteral(part) : this.emit(part)))
				.join(', ')}].join('')`;
		if (ts.isNumericLiteral(n)) return jsLiteral(Number(n.text));
		if (n.kind === K.TrueKeyword) return 'true';
		if (n.kind === K.FalseKeyword) return 'false';
		if (n.kind === K.NullKeyword) return 'null';
		if (ts.isIdentifier(n)) return this.identifier(n);
		if (ts.isPropertyAccessExpression(n)) {
			this.checkPropertyAccess(n);
			const base = this.emit(n.expression);
			const key = n.name.text;
			// Read the common case, a present value of a variable, directly; get() handles the rest
			// (missing keys, nullish bases) and names that values inherit, such as `constructor`.
			if (!ts.isOptionalChain(n) && /^\w+$/.test(base) && !INHERITED.has(key))
				return `(${base}?.${key} ?? $.get(${base}, ${jsLiteral(key)}, false))`;
			return `$.get(${base}, ${jsLiteral(key)}, ${ts.isOptionalChain(n)})`;
		}
		if (ts.isElementAccessExpression(n)) {
			this.checkElementAccess(n);
			return `$.get(${this.emit(n.expression)}, ${this.emit(n.argumentExpression)}, ${ts.isOptionalChain(n)})`;
		}
		if (ts.isArrayLiteralExpression(n)) {
			this.checkArrayLiteral(n);
			return `[${n.elements.map((item) => this.emit(item)).join(', ')}]`;
		}
		if (ts.isObjectLiteralExpression(n))
			return `({${n.properties
				.map((p) => {
					if (ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer)
						return `[${jsLiteral(p.name.text)}]: ${this.emit(p.name)}`;
					if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name))
						return this.fail(p, 'Only explicit object properties are supported.');
					return `[${jsLiteral((p.name as ts.Identifier).text)}]: ${this.emit(p.initializer)}`;
				})
				.join(', ')}})`;
		if (ts.isPrefixUnaryExpression(n)) {
			if (n.operator === K.ExclamationToken) return `(!${this.emit(n.operand)})`;
			if (
				(n.operator === K.MinusToken || n.operator === K.PlusToken) &&
				this.is(n.operand, ts.TypeFlags.NumberLike)
			)
				return `(${n.operator === K.MinusToken ? '-' : '+'} ${this.emit(n.operand)})`;
			return this.fail(n, 'Unsupported unary operator.');
		}
		if (ts.isConditionalExpression(n))
			return `(${this.emit(n.condition)} ? ${this.emit(n.whenTrue)} : ${this.emit(n.whenFalse)})`;
		if (ts.isBinaryExpression(n)) return this.binary(n);
		return this.unsupported(n);
	}

	private call(n: ts.CallExpression): string {
		if (this.isSlotRender(n))
			return `(await $.slot(slots, ${n.arguments.map((argument) => this.emit(argument)).join(', ')}))`;
		const callee = n.expression;
		if (
			ts.isPropertyAccessExpression(callee) &&
			ts.isIdentifier(callee.expression) &&
			callee.expression.text === 'server'
		) {
			const root = this.checker.declaration(this.checker.getSymbolAtLocation(callee.expression));
			if (!this.serverMethods.has(callee.name.text) || (root && ts.isParameterDeclaration(root)))
				return this.fail(n, 'Only declared Server methods can be called.');
			if (
				ts.isOptionalChain(n) ||
				ts.isOptionalChain(callee) ||
				n.typeArguments?.length ||
				n.arguments.some(ts.isSpreadElement)
			)
				return this.fail(n, 'Server methods require direct calls with positional arguments.');
			return this.serverCall(
				callee,
				n.arguments.map((argument) => this.emit(argument)),
			);
		}
		const evaluate = this.buildTimeCalls.get(n);
		if (!evaluate) return this.unsupported(n);
		evaluate();
		const { value } = this.buildTimeValues.get(n)!;
		this.checkValue(value, this.checker.getTypeAtLocation(n), n);
		return jsLiteral(value);
	}

	/** A call of a declared `Server` method. */
	protected serverCall(callee: ts.PropertyAccessExpression, args: string[]): string {
		return `server[${jsLiteral(callee.name.text)}](${args.join(', ')})`;
	}

	private identifier(n: ts.Identifier): string {
		const declaration = this.checker.declaration(this.bindingSymbol(n));
		if (declaration && ts.isParameterDeclaration(declaration))
			return this.parameterName(declaration);
		if (n.text === 'undefined' || n.text === 'props' || n.text === 'server') return n.text;
		this.constantNamesUsed.add(n.text);
		// The compiler reports a name without a value.
		if (!Object.hasOwn(this.constants, n.text)) return 'undefined';
		const value = this.constants[n.text];
		this.checkValue(value, this.checker.getTypeAtLocation(n), n);
		try {
			serializable(value);
		} catch (e) {
			return this.fail(n, (e as Error).message);
		}
		return `(${jsLiteral(value)})`;
	}

	private binary(n: ts.BinaryExpression): string {
		const op = n.operatorToken.kind;
		const both = (flags: ts.TypeFlags) => this.is(n.left, flags) && this.is(n.right, flags);
		const numbers = both(ts.TypeFlags.NumberLike);
		if (op === K.EqualsEqualsEqualsToken || op === K.ExclamationEqualsEqualsToken) {
			if (!both(SCALAR)) return this.fail(n, 'Strict comparisons support scalar values only.');
			const equal = `$.equal(${this.emit(n.left)}, ${this.emit(n.right)})`;
			return op === K.EqualsEqualsEqualsToken ? equal : `(!${equal})`;
		}
		if (op === K.PlusToken) {
			if (!numbers && !both(ts.TypeFlags.StringLike))
				return this.fail(n, 'Addition requires two numbers or two strings.');
		} else if (NUMERIC.has(op)) {
			if (!numbers) return this.fail(n, 'This operator requires numeric operands.');
		} else if (
			op !== K.AmpersandAmpersandToken &&
			op !== K.BarBarToken &&
			op !== K.QuestionQuestionToken
		)
			return this.fail(n, 'Unsupported binary operator.');
		// Each operand has its own parentheses: JavaScript rejects `-1 ** 2` and `a || b ?? c`.
		return `((${this.emit(n.left)}) ${n.operatorToken.getText()} (${this.emit(n.right)}))`;
	}
}
