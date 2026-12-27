import * as ts from './ts.js';

/** JavaScript's own `Date` and `Map`, which islands can receive besides what JSON has. */
export type Builtin = { kind: 'date' } | { kind: 'map'; key: 'string' | 'number'; value: ts.Type };

/** Whether a call is JavaScript's `JSON.stringify()`. */
export function isStringify(checker: ts.Checker, n: ts.CallExpression): boolean {
	const callee = n.expression;
	return (
		ts.isPropertyAccessExpression(callee) &&
		ts.isIdentifier(callee.expression) &&
		callee.expression.text === 'JSON' &&
		callee.name.text === 'stringify' &&
		checker.getTypeAtLocation(callee.expression).getSymbol()?.name === 'JSON'
	);
}

/** The builtin that a type is, unless it is a type of the project with that name. */
export function builtinOf(checker: ts.Checker, type: ts.Type): Builtin | undefined {
	if (!(type.flags & ts.TypeFlags.Object)) return;
	const name = type.getSymbol()?.name;
	if (name === 'Date') return checker.getPropertyOfType(type, 'getTime') && { kind: 'date' };
	if (name !== 'Map' && name !== 'ReadonlyMap') return;
	if (!checker.getPropertyOfType(type, 'forEach')) return;
	const [key, value] = checker.getTypeArguments(type as ts.TypeReference);
	if (!key || !value) return;
	const keys = ts.members(key);
	if (keys.length && keys.every((t) => !!(t.flags & ts.TypeFlags.StringLike)))
		return { kind: 'map', key: 'string', value };
	if (keys.length && keys.every((t) => !!(t.flags & ts.TypeFlags.NumberLike)))
		return { kind: 'map', key: 'number', value };
}
