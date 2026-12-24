import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';
import { ts, type Config } from 'xph';
import { declarationsOf } from './typescript.js';

type Span = [start: number, end: number];

/** A name that a component's frontmatter imports from a file of a UI framework. */
export interface IslandImport {
	name: string;
	path: string;
	/** The export it names; undefined for the file itself. */
	exported?: string;
	/** Where the import names it, in the component. */
	spans: Span[];
	specifier: Span;
}

/** What a component imports from files that a configured renderer handles. */
export function islandImports(text: string, config: Partial<Config>): IslandImport[] {
	const extensions = (config.renderers ?? []).flatMap((renderer) => renderer.extensions);
	const front = /^---[^\S\r\n]*\r?\n([\s\S]*?)^---/m.exec(text);
	if (!extensions.length || front?.index !== 0) return [];
	const offset = front[0].indexOf('\n') + 1;
	const file = ts.parse('/frontmatter.ts', front[1]);
	const span = (node: ts.Node): Span => [offset + node.getStart(file), offset + node.end];
	return file.statements.flatMap((statement) => {
		if (!ts.isImportDeclaration(statement)) return [];
		const path = (statement.moduleSpecifier as ts.StringLiteral).text;
		if (!extensions.some((extension) => path.endsWith(extension))) return [];
		const { name, namedBindings } = statement.importClause ?? {};
		const specifier = span(statement.moduleSpecifier);
		return [
			...(name
				? [{ name: name.text, path, exported: 'default', spans: [span(name)], specifier }]
				: []),
			...(namedBindings && ts.isNamedImports(namedBindings)
				? namedBindings.elements.map((binding) => ({
						name: binding.name.text,
						path,
						exported: (binding.propertyName ?? binding.name).text,
						spans: [span(binding)],
						specifier,
					}))
				: []),
		];
	});
}

/** The file that a component imports an island from, if it exists. */
export function islandFile(component: string, path: string): string | undefined {
	if (path.startsWith('.') || isAbsolute(path)) {
		const file = resolve(dirname(component), path);
		return existsSync(file) ? file : undefined;
	}
	try {
		return createRequire(component).resolve(path);
	} catch {
		return undefined;
	}
}

/** The declarations, in the island's props, of the property of `publicClientData` at `pos`. */
export function islandDataProperty(
	file: ts.SourceFile,
	checker: ts.Program['checker'],
	pos: number,
): ts.Node[] {
	let property: ts.PropertyAssignment | undefined;
	const find = (node: ts.Node, inData: boolean) => {
		if (pos < node.getFullStart() || pos > node.end) return;
		if (ts.isJsxAttribute(node)) inData = node.name.getText(file) === 'publicClientData';
		if (
			inData &&
			ts.isPropertyAssignment(node) &&
			pos >= node.name.getStart(file) &&
			pos <= node.name.end
		)
			property = node;
		ts.forEachChild(node, (child) => find(child, inData));
	};
	find(file, false);
	if (!property || (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name)))
		return [];
	const name = property.name.text;
	const type = checker.getContextualType(property.parent as ts.ObjectLiteralExpression);
	const nodes = (type ? ts.members(type) : []).flatMap((part) =>
		declarationsOf(checker.getPropertyOfType(part, name)),
	);
	return [...new Set(nodes)]
		.filter((node) => node.getSourceFile() !== file)
		.map((node) => ('name' in node && node.name ? (node.name as ts.Node) : node));
}
