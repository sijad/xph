import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathOptions } from './aliases.js';
import * as ts from './ts.js';
import type { Contract } from './types.js';
import { builtinOf } from './builtins.js';
import { isSafeHTML } from './safe-html.js';
import { hasFunction } from './contracts.js';

type Resolver = (name: string) => Contract;

interface Resolved {
	/** What the program read, and its text. */
	files: [string, string][];
	contracts: Map<string, Contract>;
	/** The program, while it is one of the last used. */
	created?: ReturnType<typeof createResolver>;
}
// Editor queries and rebuilds resolve the same frontmatter repeatedly; its contracts are reused
// while every project and package file its program read is unchanged.
const resolved = new Map<string, Resolved>();
const live = new Set<Resolved>();

const read = (name: string) => {
	try {
		return readFileSync(name, 'utf8');
	} catch {
		return undefined;
	}
};

/** Resolve imported and computed contracts without executing their modules. */
export function contractResolver(filename: string, code: string): Resolver {
	filename = ts.typescriptName(filename);
	const key = [filename, code, JSON.stringify(pathOptions(dirname(filename)))].join('\0');
	const cached = resolved.get(key);
	resolved.delete(key);
	if (cached?.files.every(([name, text]) => read(name) === text)) {
		resolved.set(key, cached);
		return resolverOf(cached, filename, code);
	}
	const created = createResolver(filename, code);
	const { program } = created;
	const files = program.imported.map((name) => [name, read(name) ?? ''] as [string, string]);
	const entry: Resolved = { files, contracts: new Map(), created };
	// An unresolved import could resolve to a file created later, so such programs are not reused.
	// Component imports never resolve here: XPH declares them.
	const unresolved = [...program.importsOf([filename])[0]].some(
		([specifier, file]) => !file && !specifier.endsWith('.xph'),
	);
	if (!unresolved) {
		resolved.set(key, entry);
		if (resolved.size > 2000) resolved.delete(resolved.keys().next().value!);
	}
	return resolverOf(entry, filename, code);
}

function resolverOf(entry: Resolved, filename: string, code: string): Resolver {
	return (name) => {
		let contract = entry.contracts.get(name);
		if (contract) return contract;
		entry.created ??= createResolver(filename, code);
		live.delete(entry);
		live.add(entry);
		if (live.size > 16) {
			const [oldest] = live;
			live.delete(oldest);
			oldest.created?.program.dispose();
			oldest.created = undefined;
		}
		contract = entry.created.resolve(name);
		entry.contracts.set(name, contract);
		return contract;
	};
}

function createResolver(filename: string, code: string) {
	const program = ts.createProgram(new Map([[filename, code]]), {
		strict: true,
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		skipLibCheck: true,
		types: [],
		...pathOptions(dirname(filename)),
	});
	const file = program.sourceFile(filename)!;
	const { checker } = program;
	/** The type of what is declared with `?`, without the `undefined` that this adds. */
	function defined(type: ts.Type, seen: Set<ts.Type>): Contract {
		if (!type.isUnionType()) return convert(type, seen);
		const types = type.getTypes().filter((t) => !(t.flags & ts.TypeFlags.Undefined));
		return types.length === 1
			? convert(types[0], seen)
			: { kind: 'union', types: types.map((t) => convert(t, seen)) };
	}
	function convert(type: ts.Type, seen = new Set<ts.Type>()): Contract {
		if (type.flags & ts.TypeFlags.StringLiteral)
			return { kind: 'literal', value: (type as ts.StringLiteralType).value };
		if (type.flags & ts.TypeFlags.NumberLiteral)
			return { kind: 'literal', value: (type as ts.NumberLiteralType).value };
		if (type.flags & ts.TypeFlags.BooleanLiteral)
			return { kind: 'literal', value: checker.typeToString(type) === 'true' };
		if (type.flags & ts.TypeFlags.String) return { kind: 'string' };
		// Template literal types are strings at runtime; the pattern is kept for type-checking.
		if (type.flags & ts.TypeFlags.TemplateLiteral)
			return { kind: 'string', pattern: checker.typeToString(type) };
		if (type.flags & ts.TypeFlags.Number) return { kind: 'number' };
		if (type.flags & ts.TypeFlags.Boolean) return { kind: 'boolean' };
		if (type.flags & ts.TypeFlags.Null) return { kind: 'null' };
		// Symbol-only brands carry TypeScript metadata, not runtime object fields.
		if (isSafeHTML(checker, type)) return { kind: 'string', html: true };
		if (type.isIntersectionType()) {
			const primitive = type
				.getTypes()
				.find(
					(part) =>
						!!(
							part.flags &
							(ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)
						),
				);
			const brands = type.getTypes().filter((part) => part !== primitive);
			if (
				primitive &&
				brands.length &&
				brands.every(
					(brand) =>
						!!(brand.flags & ts.TypeFlags.Object) &&
						!brand.getCallSignatures().length &&
						!brand.getConstructSignatures().length &&
						!checker.getIndexInfosOfType(brand).length &&
						brand.getProperties().every((property) =>
							property.declarations.every((handle) => {
								const { name } = handle.resolve() as { name?: ts.Node };
								return (
									name &&
									ts.isComputedPropertyName(name) &&
									!!(checker.getTypeAtLocation(name.expression).flags & ts.TypeFlags.UniqueESSymbol)
								);
							}),
						),
				)
			)
				// `string & {}` keeps the literals next to it in a union, for completions.
				return primitive.flags & ts.TypeFlags.String &&
					brands.every((brand) => !brand.getProperties().length)
					? { kind: 'string', pattern: '(string & {})' }
					: convert(primitive, seen);
		}

		if (seen.has(type)) throw new Error('Recursive contracts are unsupported.');
		const next = new Set(seen).add(type);
		if (type.isUnionType())
			return { kind: 'union', types: type.getTypes().map((t) => convert(t, next)) };
		if (
			checker.isArrayType(type) ||
			(type.getSymbol()?.name === 'ReadonlyArray' && type.flags & ts.TypeFlags.Object)
		) {
			return {
				kind: 'array',
				element: convert(checker.getTypeArguments(type as ts.TypeReference)[0], next),
			};
		}
		const builtin = builtinOf(checker, type);
		if (builtin)
			return builtin.kind === 'map' ? { ...builtin, value: convert(builtin.value, next) } : builtin;
		if (type.flags & ts.TypeFlags.Object || type.isIntersectionType()) {
			const signatures = type.getCallSignatures();
			if (signatures.length) {
				const signature = signatures[0];
				const declaration = signature.declaration?.resolve() as ts.SignatureDeclaration | undefined;
				const parameters = signature.getParameters();
				const types = checker.getTypesOfSymbols(parameters);
				if (
					signatures.length !== 1 ||
					signature.typeParameters?.length ||
					declaration?.parameters.some((p) => p.dotDotDotToken || p.initializer)
				)
					throw new Error(
						'Server methods require one non-generic signature, without rest parameters or defaults.',
					);
				const callable: Extract<Contract, { kind: 'function' }> = {
					kind: 'function',
					parameters: parameters.map((p, i) =>
						declaration?.parameters[i]?.questionToken
							? { name: p.name, type: defined(types[i], next), optional: true }
							: { name: p.name, type: convert(types[i], next) },
					),
					returns: convert(signature.getReturnType(), next),
				};
				if (callable.parameters.some((p) => hasFunction(p.type)) || hasFunction(callable.returns))
					throw new Error('Server method arguments and results must be data contracts.');
				return callable;
			}
			if (checker.isTupleType(type)) throw new Error('Tuples are unsupported in contracts.');
			const indexes = checker.getIndexInfosOfType(type);
			if (indexes.length > 1 && indexes.some((index) => index.valueType !== indexes[0].valueType))
				throw new Error('Contracts do not support different string and number index values.');
			if (
				indexes.some(
					(index) => !(index.keyType.flags & (ts.TypeFlags.String | ts.TypeFlags.Number)),
				)
			)
				throw new Error('Contract dictionary keys must be string or number.');
			const index =
				indexes.find((index) => !!(index.keyType.flags & ts.TypeFlags.String)) ?? indexes[0];
			const fields: Extract<Contract, { kind: 'object' }>['fields'] = Object.create(null);
			const properties = type.getProperties();
			const types = checker.getTypesOfSymbols(properties);
			for (const [i, property] of properties.entries()) {
				const optional = !!(property.flags & ts.SymbolFlags.Optional);
				const value = types[i];
				fields[property.name] = {
					optional,
					type: optional ? defined(value, next) : convert(value, next),
				};
			}
			return {
				kind: 'object',
				fields,
				...(index
					? {
							index: {
								key:
									index.keyType.flags & ts.TypeFlags.String
										? ('string' as const)
										: ('number' as const),
								value: convert(index.valueType, next),
							},
						}
					: {}),
			};
		}
		throw new Error(`Unsupported contract: ${checker.typeToString(type)}.`);
	}
	const resolve: Resolver = (name) => {
		const declaration = file.statements.find(
			(n) => (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) && n.name.text === name,
		);
		if (!declaration) throw new Error(`Unknown contract ${name}.`);
		const errors = program
			.diagnostics(filename)
			.types.filter((d) => d.pos >= declaration.getStart() && d.pos < declaration.end);
		if (errors.length) throw new Error(errors.map(ts.message).join('\n'));
		return convert(checker.getTypeAtLocation(declaration));
	};
	return { program, resolve };
}
