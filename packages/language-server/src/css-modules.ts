import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cssClasses, position, resolveCSS, ts } from 'xph';

/** A name that a script imports from a CSS module: all its classes, or one. */
interface ClassImport {
	name: string;
	path: string;
	/** The class it names; undefined for all. */
	exported?: string;
}

/** A rule that defines a name, in the text of a stylesheet. */
interface Definition {
	name: string;
	start: number;
	end: number;
	/** Where the rule is. */
	rule: [start: number, end: number];
}

/** A script, as a part of a component: its frontmatter, or a `<script>`. */
export interface ScriptRegion {
	start: number;
	end: number;
}

const MODULE = /\.module\.(?:css|scss|sass)$/;

function classImports(code: string) {
	const file = ts.parse('/script.ts', code);
	const imports: ClassImport[] = [];
	const specifiers: { path: string; start: number; end: number }[] = [];
	for (const statement of file.statements) {
		if (!ts.isImportDeclaration(statement)) continue;
		const { moduleSpecifier } = statement;
		const path = (moduleSpecifier as ts.StringLiteral).text;
		if (!MODULE.test(path)) continue;
		specifiers.push({ path, start: moduleSpecifier.getStart(file), end: moduleSpecifier.end });
		const { name, namedBindings } = statement.importClause ?? {};
		if (name) imports.push({ name: name.text, path });
		if (!namedBindings) continue;
		if (ts.isNamespaceImport(namedBindings)) imports.push({ name: namedBindings.name.text, path });
		else
			for (const binding of namedBindings.elements) {
				const exported = (binding.propertyName ?? binding.name).text;
				imports.push({
					name: binding.name.text,
					path,
					exported: exported === 'default' ? undefined : exported,
				});
			}
	}
	return { imports, specifiers };
}

/** Blank out what is not code, keeping every offset. */
const maskCSS = (text: string, sass: boolean) =>
	text.replace(
		sass
			? /\/\*[^]*?\*\/|(?<![:(])\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|#\{[^}]*\}/g
			: /\/\*[^]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
		(part) => part.replace(/[^\n]/g, ' '),
	);

interface Block {
	selector: string;
	start: number;
	end: number;
	children: Block[];
}

/** The rules of a stylesheet, and those inside them. */
function blocks(text: string): Block[] {
	const root: Block = { selector: '', start: 0, end: text.length, children: [] };
	const stack = [root];
	let from = 0;
	for (let at = 0; at < text.length; at++) {
		const char = text[at];
		if (char === '{') {
			const written = text.slice(from, at);
			const start = from + written.length - written.trimStart().length;
			const block = { selector: written.trim(), start, end: text.length, children: [] };
			stack.at(-1)!.children.push(block);
			stack.push(block);
		} else if (char === '}') {
			if (stack.length > 1) stack.pop()!.end = at + 1;
		} else if (char !== ';') continue;
		from = at + 1;
	}
	return root.children;
}

/** The same for Sass's indented syntax. */
function indentedBlocks(text: string): Block[] {
	const root: Block & { indent: number } = {
		selector: '',
		start: 0,
		end: text.length,
		children: [],
		indent: -1,
	};
	const stack = [root];
	let at = 0;
	for (const line of text.split('\n')) {
		const selector = line.trim();
		const end = at + line.trimEnd().length;
		if (selector) {
			const indent = line.length - line.trimStart().length;
			while (stack.length > 1 && stack.at(-1)!.indent >= indent) stack.pop();
			for (const block of stack.slice(1)) block.end = end;
			const block = { selector, start: at + indent, end, children: [], indent };
			stack.at(-1)!.children.push(block);
			stack.push(block);
		}
		at += line.length + 1;
	}
	// A line with nothing inside it is a declaration.
	const rules = (list: Block[]): Block[] =>
		list
			.filter((block) => block.children.length)
			.map((block) => ({ ...block, children: rules(block.children) }));
	return rules(root.children);
}

const NAME = String.raw`(?:[\w-]|[^\x00-\x7F]|\\[^\n])+`;

/** Where a stylesheet defines classes, ids and keyframes, also as `&-suffix` in Sass. */
export function definitions(text: string, file: string): Definition[] {
	const sass = /\.s[ac]ss$/.test(file);
	const masked = maskCSS(text, sass);
	const found: Definition[] = [];
	const visit = (list: Block[], parents: string[]) => {
		for (const { selector, start, end, children } of list) {
			const add = (name: string, at: number, length: number) =>
				found.push({
					name: name.replace(/\\(.)/g, '$1'),
					start: start + at,
					end: start + at + length,
					rule: [start, end],
				});
			let last = parents;
			const keyframes = /^@(?:-\w+-)?keyframes\s+/.exec(selector);
			if (keyframes) {
				const name = selector.slice(keyframes[0].length);
				add(name, keyframes[0].length, name.length);
				continue;
			}
			if (!selector.startsWith('@')) {
				last = [];
				let offset = 0;
				for (const part of selector.split(',')) {
					let names: string[] = [];
					for (const match of part.matchAll(new RegExp(`[.#](?!\\d)${NAME}|&${NAME}`, 'g'))) {
						const at = offset + match.index;
						if (match[0][0] === '&') {
							names = parents.map((parent) => parent + match[0].slice(1));
							for (const name of names) add(name, at, match[0].length);
						} else {
							names = [match[0].slice(1)];
							add(names[0], at + 1, match[0].length - 1);
						}
					}
					last.push(...(names.length || !part.includes('&') ? names : parents));
					offset += part.length + 1;
				}
			}
			visit(children, last);
		}
	};
	visit(file.endsWith('.sass') ? indentedBlocks(masked) : blocks(masked), []);
	return found;
}

/** A module's class names, and what its files say about them. */
async function readModule(file: string, root: string, unsaved: ReadonlyMap<string, string>) {
	const texts = new Map<string, string>();
	const read = async (path: string) => {
		const text = unsaved.get(path) ?? (await readFile(path, 'utf8').catch(() => undefined));
		if (text !== undefined) texts.set(path, text);
	};
	await read(file);
	// Not while the stylesheet has an error, such as one that is being written.
	const compiled = await cssClasses(file, root).catch(() => undefined);
	await Promise.all((compiled?.inputs ?? []).filter((path) => path !== file).map(read));
	const found = [...texts].flatMap(([path, text]) =>
		definitions(text, path).map((definition) => ({ ...definition, path, text })),
	);
	return {
		names: compiled?.names ?? [...new Set(found.map(({ name }) => name))],
		/** Its own first: a file that it composes from has classes that it does not export. */
		find(name: string) {
			const all = found.filter((definition) => definition.name === name);
			const own = all.filter(({ path }) => path === file);
			return own.length ? own : all;
		},
	};
}

type Module = Awaited<ReturnType<typeof readModule>>;

const documentation = (module: Module, name: string) => {
	const rules = module.find(name).map(({ text, path, rule: [start, end] }) => {
		// As written from the start of its line, without that indentation.
		const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
		const indent = /^\s*/.exec(line)![0];
		return {
			language: /\w+$/.exec(path)![0],
			code: text
				.slice(start, end)
				.split('\n')
				.map((each) => (each.startsWith(indent) ? each.slice(indent.length) : each))
				.join('\n'),
		};
	});
	const unique = [...new Map(rules.map((rule) => [rule.code, rule])).values()].slice(0, 5);
	return unique.length
		? {
				kind: 'markdown',
				value: unique
					.map(({ language, code }) => `\`\`\`${language}\n${code}\n\`\`\``)
					.join('\n\n'),
			}
		: undefined;
};

/**
 * Answer a question about a class of a CSS module, in a component's code at `offset`. Undefined
 * when it is about something else. `script` is what has the imports.
 */
export async function queryCSSModule(
	method: string,
	text: string,
	offset: number,
	script: ScriptRegion,
	component: string,
	root: string,
	unsaved: ReadonlyMap<string, string>,
): Promise<any> {
	const code = text.slice(script.start, script.end);
	if (!code.includes('.module.')) return;
	const { imports, specifiers } = classImports(code);
	const range = (start: number, end: number, source = text) => ({
		start: position(source, start),
		end: position(source, end),
	});
	const fileOf = (path: string) => {
		try {
			return resolveCSS(path, dirname(component));
		} catch {
			return undefined;
		}
	};
	const top = (path: string) => {
		const file = fileOf(path);
		return file && [{ uri: pathToFileURL(file).href, range: range(0, 0) }];
	};
	const specifier = specifiers.find(
		({ start, end }) => offset >= script.start + start && offset <= script.start + end,
	);
	if (specifier) return method === 'textDocument/definition' ? top(specifier.path) : undefined;

	const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
	const rest = text.slice(offset);
	const member =
		/(?<![\w$.])([\w$]+)(\s*\??\.\s*)([\w$]*)$/.exec(line) ??
		/(?<![\w$.])([\w$]+)(\s*(?:\?\.)?\[\s*(['"`]))((?:(?!\3).)*)$/.exec(line);
	const whole =
		member && imports.find(({ name, exported }) => name === member[1] && exported === undefined);
	if (whole) {
		const quote = member.length > 4 ? member[3] : undefined;
		const typed = member.at(-1)!;
		const after = quote
			? new RegExp(`^[^${quote}\\n]*(?=${quote})`).exec(rest)?.[0]
			: /^[\w$]*/.exec(rest)![0];
		const start = offset - typed.length;
		const end = offset + (after ?? '').length;
		const file = fileOf(whole.path);
		if (!file) return;
		const module = await readModule(file, root, unsaved);
		if (method === 'textDocument/completion') {
			const dot = start - member[2].length;
			return {
				isIncomplete: false,
				items: module.names.map((name) => {
					// A name that needs quotes also replaces the dot.
					const plain = quote || /^[A-Za-z_$][\w$]*$/.test(name);
					const string = JSON.stringify(name).slice(1, -1).replaceAll("'", "\\'");
					return {
						label: name,
						kind: 10,
						documentation: documentation(module, name),
						...(plain
							? { textEdit: { range: range(start, end), newText: name } }
							: {
									filterText: text.slice(dot, start) + name,
									textEdit: { range: range(dot, end), newText: `['${string}']` },
								}),
					};
				}),
			};
		}
		return describe(method, module, typed + (after ?? ''), range(start, end));
	}
	if (method === 'textDocument/completion') return;
	const before = /[\w$]*$/.exec(line)![0];
	const start = offset - before.length;
	const name = before + /^[\w$]*/.exec(rest)![0];
	const binding = imports.find((each) => each.name === name);
	// Not the property in `a.name`, or a string.
	if (!binding || /(?:(?<!\.\.)\.\s*|['"`])$/.test(text.slice(0, start))) return;
	if (binding.exported === undefined)
		return method === 'textDocument/definition' ? top(binding.path) : undefined;
	const file = fileOf(binding.path);
	if (!file) return;
	const module = await readModule(file, root, unsaved);
	return describe(method, module, binding.exported, range(start, start + name.length));
}

function describe(method: string, module: Module, name: string, range: object) {
	if (method === 'textDocument/hover') {
		const contents = documentation(module, name);
		return contents && { contents, range };
	}
	const found = module.find(name);
	if (!found.length) return;
	return found.map(({ path, text, start, end }) => ({
		uri: pathToFileURL(path).href,
		range: { start: position(text, start), end: position(text, end) },
	}));
}
