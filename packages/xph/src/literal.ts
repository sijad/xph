import ts from 'typescript';

const NOT_LITERAL = 'Frontmatter constants must be literal data.';

/** Throw unless a value can be emitted as a PHP literal: plain data without cycles. */
export function serializable(v: unknown, seen = new Set<unknown>()): void {
	if (
		v === null ||
		typeof v === 'string' ||
		typeof v === 'boolean' ||
		(typeof v === 'number' && Number.isFinite(v))
	)
		return;
	if (typeof v !== 'object' || seen.has(v))
		throw new Error('Template build-time bindings must be serializable constants.');
	seen.add(v);
	if (Array.isArray(v)) {
		for (const value of v) serializable(value, new Set(seen));
		return;
	}
	if (
		Object.prototype.toString.call(v) === '[object Object]' &&
		(Object.getPrototypeOf(v) === null || Object.getPrototypeOf(v)?.constructor?.name === 'Object')
	) {
		for (const value of Object.values(v!)) serializable(value, new Set(seen));
		return;
	}
	throw new Error('Template build-time bindings must be serializable constants.');
}

/**
 * The value of a frontmatter constant, read from its syntax: strings, numbers, booleans,
 * null, and arrays or plain objects of them. String `+` concatenation, `as const`,
 * `satisfies T` and references to earlier constants are allowed. Nothing is executed.
 */
export function literalValue(n: ts.Expression, scope: Record<string, unknown> = {}): unknown {
	const value = (n: ts.Expression) => literalValue(n, scope);
	const reference = (name: string) => {
		if (!Object.hasOwn(scope, name)) throw new Error(NOT_LITERAL);
		return structuredClone(scope[name]);
	};
	if (
		ts.isParenthesizedExpression(n) ||
		ts.isAsExpression(n) ||
		ts.isSatisfiesExpression(n) ||
		ts.isTypeAssertionExpression(n)
	)
		return value(n.expression);
	if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
	if (ts.isNumericLiteral(n)) return Number(n.text);
	if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
	if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
	if (n.kind === ts.SyntaxKind.NullKeyword) return null;
	if (ts.isIdentifier(n)) return reference(n.text);
	if (
		ts.isPrefixUnaryExpression(n) &&
		n.operator === ts.SyntaxKind.MinusToken &&
		ts.isNumericLiteral(n.operand)
	)
		return -Number(n.operand.text);
	if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
		const left = value(n.left),
			right = value(n.right);
		if (typeof left === 'string' && typeof right === 'string') return left + right;
		throw new Error(NOT_LITERAL);
	}
	if (ts.isArrayLiteralExpression(n))
		return n.elements.map((element) => {
			if (ts.isSpreadElement(element) || ts.isOmittedExpression(element))
				throw new Error(NOT_LITERAL);
			return value(element);
		});
	if (ts.isObjectLiteralExpression(n)) {
		const object: Record<string, unknown> = {};
		for (const property of n.properties) {
			if (ts.isShorthandPropertyAssignment(property) && !property.objectAssignmentInitializer) {
				Object.defineProperty(object, property.name.text, {
					value: reference(property.name.text),
					enumerable: true,
					writable: true,
					configurable: true,
				});
				continue;
			}
			if (!ts.isPropertyAssignment(property)) throw new Error(NOT_LITERAL);
			const name = property.name;
			const key =
				ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
					? name.text
					: undefined;
			if (key === undefined) throw new Error(NOT_LITERAL);
			Object.defineProperty(object, key, {
				value: value(property.initializer),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		return object;
	}
	throw new Error(NOT_LITERAL);
}

/** Literal constants of a component's frontmatter, for adapters (e.g. block metadata). */
export function frontmatterConstants(source: string, filename = 'component.xph') {
	const front = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m.exec(source);
	const constants: Record<string, unknown> = {};
	if (!front || front.index !== 0) return constants;
	const sf = ts.createSourceFile(filename + '.ts', front[1], ts.ScriptTarget.Latest, true);
	for (const statement of sf.statements) {
		if (
			!ts.isVariableStatement(statement) ||
			!(statement.declarationList.flags & ts.NodeFlags.Const) ||
			statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
		)
			continue;
		for (const d of statement.declarationList.declarations) {
			if (!ts.isIdentifier(d.name) || !d.initializer) continue;
			// Constants computed at runtime are skipped; later references to them are too.
			try {
				const value = literalValue(d.initializer, constants);
				serializable(value);
				constants[d.name.text] = value;
			} catch {
				continue;
			}
		}
	}
	return constants;
}
