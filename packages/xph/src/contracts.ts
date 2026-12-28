import * as ts from './ts.js';
import type { Contract } from './types.js';
export const emptyContract: Contract = { kind: 'object', fields: {} };
/** Stands for the built-in `SafeHTML` among a component's types. */
export const SAFE_HTML = {} as ts.TypeNode;
/** The syntactic reader cannot express this type, but the type-checker resolver may. */
export class SyntaxOnlyContractError extends Error {}
export function contract(
	node: ts.TypeNode,
	aliases: Map<string, ts.TypeNode | ts.InterfaceDeclaration>,
	seen = new Set<string>(),
): Contract {
	switch (node.kind) {
		case ts.SyntaxKind.StringKeyword:
			return { kind: 'string' };
		case ts.SyntaxKind.NumberKeyword:
			return { kind: 'number' };
		case ts.SyntaxKind.BooleanKeyword:
			return { kind: 'boolean' };
	}
	if (ts.isParenthesizedTypeNode(node)) return contract(node.type, aliases, seen);
	if (ts.isFunctionTypeNode(node)) return functionContract(node, aliases, seen);
	if (ts.isLiteralTypeNode(node)) {
		if (node.literal.kind === ts.SyntaxKind.NullKeyword) return { kind: 'null' };
		if (ts.isStringLiteral(node.literal)) return { kind: 'literal', value: node.literal.text };
		if (ts.isNumericLiteral(node.literal))
			return { kind: 'literal', value: Number(node.literal.text) };
		if (ts.isPrefixUnaryExpression(node.literal) && ts.isNumericLiteral(node.literal.operand))
			return { kind: 'literal', value: -Number(node.literal.operand.text) };
		if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(node.literal.kind))
			return { kind: 'literal', value: node.literal.kind === ts.SyntaxKind.TrueKeyword };
	}
	if (ts.isArrayTypeNode(node))
		return { kind: 'array', element: contract(node.elementType, aliases, seen) };
	if (ts.isUnionTypeNode(node))
		return { kind: 'union', types: node.types.map((t) => contract(t, aliases, seen)) };
	if (ts.isTypeReferenceNode(node)) {
		const name = node.typeName.getText();
		if (['Array', 'ReadonlyArray'].includes(name) && node.typeArguments?.length === 1)
			return { kind: 'array', element: contract(node.typeArguments[0], aliases, seen) };
		if (seen.has(name)) throw new Error(`Recursive contract ${name} is unsupported.`);
		const ref = aliases.get(name);
		if (ref === SAFE_HTML) return { kind: 'string', html: true };
		if (!ref) throw new SyntaxOnlyContractError(`Unknown contract ${name}.`);
		if (node.typeArguments?.length)
			throw new SyntaxOnlyContractError('Contract generics are unsupported.');
		const next = new Set(seen).add(name);
		return ts.isInterfaceDeclaration(ref)
			? interfaceContract(ref, aliases, next)
			: contract(ref, aliases, next);
	}
	if (ts.isTypeLiteralNode(node)) return objectContract(node.members, aliases, seen);
	throw new SyntaxOnlyContractError(`Unsupported contract: ${node.getText()}.`);
}
export function interfaceContract(
	node: ts.InterfaceDeclaration,
	aliases: Map<string, ts.TypeNode | ts.InterfaceDeclaration>,
	seen = new Set<string>([node.name.text]),
): Contract {
	if (node.typeParameters?.length)
		throw new SyntaxOnlyContractError('Contract generics are unsupported.');
	const fields: Extract<Contract, { kind: 'object' }>['fields'] = Object.create(null);
	for (const clause of node.heritageClauses ?? []) {
		for (const base of clause.types) {
			if (
				!ts.isTypeReferenceNode(base) ||
				!ts.isIdentifier(base.typeName) ||
				base.typeArguments?.length
			)
				throw new SyntaxOnlyContractError('Contract bases must be local, non-generic types.');
			const name = base.typeName.text;
			if (seen.has(name)) throw new Error(`Recursive contract ${name} is unsupported.`);
			const ref = aliases.get(name);
			if (!ref) throw new SyntaxOnlyContractError(`Unknown contract ${name}.`);
			const next = new Set(seen).add(name);
			const schema = ts.isInterfaceDeclaration(ref)
				? interfaceContract(ref, aliases, next)
				: contract(ref, aliases, next);
			if (schema.kind !== 'object')
				throw new SyntaxOnlyContractError('Contract bases must be object contracts.');
			for (const [key, field] of Object.entries(schema.fields)) {
				if (Object.hasOwn(fields, key) && JSON.stringify(fields[key]) !== JSON.stringify(field))
					throw new Error(`Conflicting inherited contract field ${key}.`);
				fields[key] = field;
			}
		}
	}
	const own = objectContract(node.members, aliases, seen);
	if (own.kind === 'object') Object.assign(fields, own.fields);
	return { kind: 'object', fields };
}
/** Whether a member is declared with `?`. */
const optional = (member: ts.PropertySignatureDeclaration | ts.MethodSignatureDeclaration) =>
	member.postfixToken?.kind === ts.SyntaxKind.QuestionToken;
function objectContract(
	members: ts.NodeArray<ts.TypeElement>,
	aliases: Map<string, ts.TypeNode | ts.InterfaceDeclaration>,
	seen = new Set<string>(),
): Contract {
	const fields: Extract<Contract, { kind: 'object' }>['fields'] = Object.create(null);
	for (const member of members) {
		if (ts.isIndexSignatureDeclaration(member))
			throw new SyntaxOnlyContractError('Unsupported contract index signature.');
		if (
			ts.isMethodSignatureDeclaration(member) &&
			member.name &&
			!ts.isComputedPropertyName(member.name) &&
			!optional(member)
		) {
			if (Object.hasOwn(fields, (member.name as ts.Identifier).text))
				throw new Error('Server method overloads are unsupported.');
			fields[(member.name as ts.Identifier).text] = {
				type: functionContract(member, aliases, seen),
				optional: false,
			};
			continue;
		}
		if (
			!ts.isPropertySignatureDeclaration(member) ||
			!member.type ||
			!member.name ||
			ts.isComputedPropertyName(member.name)
		)
			throw new Error('Contracts support explicitly typed properties only.');
		fields[(member.name as ts.Identifier).text] = {
			type: contract(member.type, aliases, seen),
			optional: optional(member),
		};
	}
	return { kind: 'object', fields };
}
export function hasFunction(type: Contract): boolean {
	if (type.kind === 'function') return true;
	if (type.kind === 'array') return hasFunction(type.element);
	if (type.kind === 'map') return hasFunction(type.value);
	if (type.kind === 'union') return type.types.some(hasFunction);
	return (
		type.kind === 'object' &&
		(Object.values(type.fields).some((field) => hasFunction(field.type)) ||
			!!(type.index && hasFunction(type.index.value)))
	);
}
function functionContract(
	node: ts.FunctionTypeNode | ts.MethodSignatureDeclaration,
	aliases: Map<string, ts.TypeNode | ts.InterfaceDeclaration>,
	seen: Set<string>,
): Contract {
	if (!node.type || node.typeParameters?.length)
		throw new Error('Server methods require explicit return types and cannot be generic.');
	const parameters = node.parameters.map((parameter) => {
		if (
			!ts.isIdentifier(parameter.name) ||
			parameter.name.text === 'this' ||
			!parameter.type ||
			parameter.dotDotDotToken ||
			parameter.initializer
		)
			throw new Error(
				'Server methods require explicitly typed parameters, without rest parameters or defaults.',
			);
		return {
			name: parameter.name.text,
			type: contract(parameter.type, aliases, seen),
			...(parameter.questionToken ? { optional: true as const } : {}),
		};
	});
	const returns = contract(node.type, aliases, seen);
	if (parameters.some((parameter) => hasFunction(parameter.type)) || hasFunction(returns))
		throw new Error('Server method arguments and results must be data contracts.');
	return { kind: 'function', parameters, returns };
}
// A string in a PHPDoc type. `*/` would end the comment, so its slash is escaped.
const phpDocString = (value: string) => JSON.stringify(value).replaceAll('*/', '*\\x2F');
/** An optional parameter can be left out, or get `null` for a missing value. */
function phpDocParameter({ type, optional }: { type: Contract; optional?: true }): string {
	if (!optional) return phpDoc(type);
	const nullable =
		type.kind === 'null' ||
		(type.kind === 'union' && type.types.some((member) => member.kind === 'null'));
	return phpDoc(type) + (nullable ? '=' : '|null=');
}
export function phpDoc(type: Contract): string {
	switch (type.kind) {
		case 'function':
			return `\\Closure(${type.parameters.map(phpDocParameter).join(', ')}): ${phpDoc(type.returns)}`;
		case 'number':
			return 'int|float';
		case 'string':
		case 'boolean':
		case 'null':
			return type.kind === 'boolean' ? 'bool' : type.kind;
		case 'literal':
			return typeof type.value === 'string' ? phpDocString(type.value) : JSON.stringify(type.value);
		case 'array':
			return `list<${phpDoc(type.element)}>`;
		case 'date':
			return '\\DateTimeInterface';
		case 'map':
			return `array<${type.key === 'number' ? 'int' : 'string'}, ${phpDoc(type.value)}>`;
		case 'union':
			return type.types.map(phpDoc).join('|');
		case 'object':
			if (type.index && !Object.keys(type.fields).length)
				return `array<${type.index.key === 'number' ? 'int' : 'string'}, ${phpDoc(type.index.value)}>`;
			return `array{${Object.entries(type.fields)
				.map(([k, v]) => `${phpDocString(k)}${v.optional ? '?' : ''}: ${phpDoc(v.type)}`)
				.join(
					', ',
				)}${type.index ? `, ...<${type.index.key === 'number' ? 'int' : 'string'}, ${phpDoc(type.index.value)}>` : ''}}`;
	}
}
export function phpLiteral(value: unknown): string {
	if (value === null || value === undefined) return 'null';
	if (typeof value === 'string')
		return "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	if (Array.isArray(value)) return '[' + value.map(phpLiteral).join(', ') + ']';
	if (typeof value === 'object')
		return (
			'[' +
			Object.entries(value!)
				.map(([k, v]) => `${phpLiteral(k)} => ${phpLiteral(v)}`)
				.join(', ') +
			']'
		);
	throw new Error('Value must be a serializable constant.');
}
/** The parameters of a function contract in TypeScript. */
const typeScriptParameters = (
	{ parameters }: Extract<Contract, { kind: 'function' }>,
	safeHTML: string,
) =>
	parameters
		.map((p) => `${p.name}${p.optional ? '?' : ''}: ${typeScriptType(p.type, safeHTML)}`)
		.join(', ');
/** A contract as a TypeScript type, in which `safeHTML` names the type of safe HTML. */
export function typeScriptType(type: Contract, safeHTML = 'SafeHTML'): string {
	const key = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
	const inner = (t: Contract) =>
		t.kind === 'union' || t.kind === 'function'
			? `(${typeScriptType(t, safeHTML)})`
			: typeScriptType(t, safeHTML);
	switch (type.kind) {
		case 'string':
			return type.html ? safeHTML : (type.pattern ?? 'string');
		case 'number':
		case 'boolean':
		case 'null':
			return type.kind;
		case 'literal':
			return typeof type.value === 'string'
				? `'${JSON.stringify(type.value).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'")}'`
				: String(type.value);
		case 'array':
			return `${inner(type.element)}[]`;
		case 'date':
			return 'Date';
		case 'map':
			return `ReadonlyMap<${type.key}, ${typeScriptType(type.value, safeHTML)}>`;
		case 'union':
			return type.types.map((t) => typeScriptType(t, safeHTML)).join(' | ');
		case 'function':
			return `(${typeScriptParameters(type, safeHTML)}) => ${typeScriptType(type.returns, safeHTML)}`;
		case 'object': {
			const fields = Object.entries(type.fields).map(([name, field]) =>
				field.type.kind === 'function'
					? `${key(name)}(${typeScriptParameters(field.type, safeHTML)}): ${typeScriptType(field.type.returns, safeHTML)}`
					: `${key(name)}${field.optional ? '?' : ''}: ${typeScriptType(field.type, safeHTML)}`,
			);
			if (type.index)
				fields.push(`[key: ${type.index.key}]: ${typeScriptType(type.index.value, safeHTML)}`);
			return fields.length ? `{ ${fields.join('; ')} }` : '{}';
		}
	}
}

/** Why JSON data does not fit a contract: one message per mismatch, such as a missing prop. */
export function contractErrors(value: unknown, type: Contract, path: string): string[] {
	const mismatch = () => [`${path} must be ${typeScriptType(type)}, not ${JSON.stringify(value)}.`];
	switch (type.kind) {
		case 'string':
		case 'number':
		case 'boolean':
			return typeof value === type.kind ? [] : mismatch();
		case 'null':
			return value === null ? [] : mismatch();
		case 'literal':
			return value === type.value ? [] : mismatch();
		case 'function':
			// Data for a Server method holds what it returns.
			return contractErrors(value, type.returns, path);
		case 'array':
			return Array.isArray(value)
				? value.flatMap((item, i) => contractErrors(item, type.element, `${path}[${i}]`))
				: mismatch();
		// JSON has dates as text, and maps as objects.
		case 'date':
			return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? [] : mismatch();
		case 'map':
			return typeof value === 'object' && value !== null && !Array.isArray(value)
				? Object.entries(value).flatMap(([key, item]) =>
						contractErrors(item, type.value, `${path}.${key}`),
					)
				: mismatch();
		case 'union':
			return type.types.some((member) => !contractErrors(value, member, path).length)
				? []
				: mismatch();
		case 'object': {
			if (typeof value !== 'object' || value === null || Array.isArray(value)) return mismatch();
			const record = value as Record<string, unknown>;
			const errors: string[] = [];
			for (const [name, field] of Object.entries(type.fields)) {
				const present = Object.hasOwn(record, name);
				// null and undefined are one value in xph.
				if (field.optional && (!present || record[name] === null)) continue;
				if (present) errors.push(...contractErrors(record[name], field.type, `${path}.${name}`));
				else errors.push(`${path}.${name} is missing; it must be ${typeScriptType(field.type)}.`);
			}
			for (const [name, item] of Object.entries(record)) {
				if (Object.hasOwn(type.fields, name)) continue;
				if (type.index) errors.push(...contractErrors(item, type.index.value, `${path}.${name}`));
				else errors.push(`${path}.${name} is not declared in ${typeScriptType(type)}.`);
			}
			return errors;
		}
	}
}

/** Where data has the JSON form of something else: a date's text, or a map's object. */
export type Restoration = { path: string[] } & (
	| { kind: 'date'; millis: number }
	| { kind: 'map'; key: 'string' | 'number' }
);

/**
 * What JSON data that fits a contract stands for besides JSON's own types. Whatever a map holds
 * comes before the map itself, so that paths stay valid while they are followed in order.
 */
export function restorations(value: unknown, type: Contract, path: string[] = []): Restoration[] {
	if (value === null || value === undefined) return [];
	const entries = (typeOf: (key: string) => Contract | undefined) =>
		Object.entries(value).flatMap(([key, item]) => {
			const of = typeOf(key);
			return of ? restorations(item, of, [...path, key]) : [];
		});
	switch (type.kind) {
		case 'date':
			return [{ path, kind: 'date', millis: Date.parse(value as string) }];
		case 'map':
			return [...entries(() => type.value), { path, kind: 'map', key: type.key }];
		case 'array':
			return entries(() => type.element);
		case 'object':
			return entries((key) =>
				Object.hasOwn(type.fields, key) ? type.fields[key].type : type.index?.value,
			);
		case 'union':
			// Text stays text in `Date | string`: prefer what JSON itself can hold.
			return (
				type.types
					.filter((member) => !contractErrors(value, member, '').length)
					.map((member) => restorations(value, member, path))
					.sort((a, b) => a.length - b.length)[0] ?? []
			);
		default:
			return [];
	}
}
