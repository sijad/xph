import { readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { build } from './build.js';
import { componentImports } from './components.js';
import { typeScriptType } from './contracts.js';
import type { CompileResult, Config, Diagnostic, IR } from './types.js';

/** What a caller needs to render a component, as `xph components` lists it. */
export interface ComponentInfo {
	/** The name renderers use: the path from srcDir without `.xph`. */
	name: string;
	/** The component file, relative to the project root. */
	file: string;
	/** `Props` as a TypeScript type. */
	props: string;
	/** `Server` as a TypeScript type, when the component declares one. */
	server?: string;
	/** Slot names the component renders; `default` is the unnamed slot. */
	slots: string[];
	/** Names of the components it renders. */
	imports: string[];
}

/** Compile the project without writing it and describe each component's contract. */
export async function inspectComponents(
	config: Config,
): Promise<{ components: ComponentInfo[]; diagnostics: Diagnostic[] }> {
	const result = await build(config, { write: false, skipPhpCheck: true });
	const root = resolve(config.root ?? '.');
	const srcDir = resolve(root, config.srcDir ?? 'src');
	const name = (file: string) =>
		relative(srcDir, file)
			.split(sep)
			.join('/')
			.replace(/\.xph$/, '');
	const components = [...result.components].map(([file, component]) => {
		const info: ComponentInfo = {
			name: name(file),
			file: relative(root, file).split(sep).join('/'),
			props: typeScriptType(component.props),
			slots: slotNames(component, readFileSync(file, 'utf8')),
			imports: componentImports(file, component).map((child) => name(child.file)),
		};
		if (component.server.kind !== 'object' || Object.keys(component.server.fields).length)
			info.server = typeScriptType(component.server);
		return info;
	});
	// Listing does not validate PHP syntax, so its skip notice is noise.
	const diagnostics = result.diagnostics.filter((d) => d.code !== 'php-check-skipped');
	return { components, diagnostics };
}

function slotNames(component: CompileResult, source: string): string[] {
	const names = new Set<string>();
	// Slots rendered to strings, which lowering keeps as expressions.
	for (const match of source.matchAll(/\bxph\.slots\.render\(\s*(['"])([^'"]+)\1/g))
		names.add(match[2]);
	const visit = (nodes: IR[]) => {
		for (const node of nodes) {
			// A slot's name is a string literal's code.
			if (node.kind === 'slot')
				names.add(
					node.name === undefined ? 'default' : node.name.replace(/^(['"`])(.*)\1$/s, '$2'),
				);
			if (node.kind === 'branch') {
				visit(node.yes);
				visit(node.no);
			} else if ('children' in node) visit(node.children);
		}
	};
	visit(component.ir);
	return [...names].sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a < b ? -1 : 1));
}

/** A listing for people and agents: one block per component. */
export function formatComponents(components: ComponentInfo[]): string {
	return components
		.map((c) =>
			[
				`${c.name} (${c.file})`,
				`  props: ${c.props}`,
				...(c.server ? [`  server: ${c.server}`] : []),
				...(c.slots.length ? [`  slots: ${c.slots.join(', ')}`] : []),
				...(c.imports.length ? [`  renders: ${c.imports.join(', ')}`] : []),
			].join('\n'),
		)
		.join('\n\n');
}
