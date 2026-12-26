import { hasWork, serializeAttributes, slotContents } from '../emit.js';
import { escapeHTML, mergedAttributes, VOID_ELEMENTS } from '../static-html.js';
import type { CompileContext } from '../context.js';
import type { MarkupHelper } from '../lower.js';
import type { ServerBlock } from '../source.js';
import type { IR } from '../types.js';
import { pascal, structOf, type RT } from '../value-types.js';
import { SELF, type GoExpressions } from './expressions.js';
import type { GoLowering } from './lower.js';
import { componentToken, goString, moduleName } from './types.js';

type Element = Extract<IR, { kind: 'element' }>;

const MARKUP = /__xph_markup_(\d+)__/g;
/** Comments around the `<script is:server>` code in a generated file. */
export const SERVER_BLOCK_START = '// <xph:server>';
export const SERVER_BLOCK_END = '// </xph:server>';
/** The import path of the runtime module. */
export const RUNTIME = 'github.com/sijad/xph/packages/xph-go';
/** Placeholders the linker replaces: the package name and the component's source path. */
export const PACKAGE_TOKEN = '__xph_package__';
export const SOURCE_TOKEN = '__xph_source__';

/**
 * Split the leading `import` declarations off a Go server block: Go only allows imports at
 * the top of a file. The imports are replaced by blank space, so line numbers stay the same.
 */
export function splitImports(code: string): {
	imports: string[];
	/** Where each of `imports` is in the block. */
	spans: { start: number; end: number }[];
	code: string;
} {
	const imports: string[] = [];
	const spans: { start: number; end: number }[] = [];
	let i = 0;
	let out = '';
	const blank = (text: string) => text.replace(/[^\n]/g, ' ');
	const skipSpace = () => {
		for (;;) {
			const space = /^\s+/.exec(code.slice(i));
			if (space) i += space[0].length;
			if (code.startsWith('//', i)) {
				const end = code.indexOf('\n', i);
				i = end < 0 ? code.length : end;
			} else if (code.startsWith('/*', i)) {
				const end = code.indexOf('*/', i + 2);
				i = end < 0 ? code.length : end + 2;
			} else return;
		}
	};
	/** One import spec, `[name] "path"`, at i. */
	const spec = (): string | undefined => {
		const match = /^(?:([A-Za-z_][\w]*|\.)[ \t]+)?("(?:[^"\\\n]|\\.)*"|`[^`]*`)/.exec(
			code.slice(i),
		);
		if (!match) return;
		i += match[0].length;
		return match[0];
	};
	for (;;) {
		const start = i;
		skipSpace();
		out += code.slice(start, i);
		if (!/^import\b/.test(code.slice(i))) break;
		const from = i;
		i += 'import'.length;
		skipSpace();
		if (code[i] === '(') {
			i++;
			for (;;) {
				skipSpace();
				if (code[i] === ')') {
					i++;
					break;
				}
				const found = spec();
				if (!found) {
					i = from;
					return { imports, spans, code: out + code.slice(i) };
				}
				imports.push(found);
				spans.push({ start: i - found.length, end: i });
				while (code[i] === ';' || code[i] === ' ' || code[i] === '\t') i++;
			}
		} else {
			const found = spec();
			if (!found) {
				i = from;
				break;
			}
			imports.push(found);
			spans.push({ start: i - found.length, end: i });
		}
		while (code[i] === ';') i++;
		out += blank(code.slice(from, i));
	}
	return { imports, spans, code: out + code.slice(i) };
}

/** The path of an import spec, such as `time` for `t "time"`. */
const importPath = (spec: string) => {
	const quoted = /("(?:[^"\\]|\\.)*"|`[^`]*`)$/.exec(spec)![1];
	return quoted.startsWith('`') ? quoted.slice(1, -1) : (JSON.parse(quoted) as string);
};

/** Whether an import spec imports the runtime as `xph`, which every generated file does. */
export function isRuntimeImport(spec: string): boolean {
	const alias = /^([A-Za-z_]\w*|\.)\s/.exec(spec)?.[1];
	return importPath(spec) === RUNTIME && (alias === undefined || alias === 'xph');
}

/**
 * Emit a component file: its props (and server) struct, a render function that writes HTML to
 * an `xph.Out`, and the `xph.Component` value. Names of components and shared types are
 * placeholders that linking resolves.
 */
export function emitGo(
	ctx: CompileContext,
	ir: IR[],
	lowering: GoLowering,
	expressions: GoExpressions,
	block: ServerBlock | undefined,
	id: string,
): string {
	const { options, error } = ctx;
	const { staticValues, stringValues, types } = expressions;
	const self = componentToken(id);
	const markupHelpers: MarkupHelper[] = lowering.markupHelpers;
	const isRenderless = (component: string) =>
		Object.values(options.components ?? {}).some((c) => c.id === component && c.renderless);
	const props = expressions.props;
	const server = expressions.server;
	const hasServer = !!block || server.of.fields.length > 0;
	if (!block && server.of.fields.length)
		error('A Server contract requires a <script is:server> block that returns it.');

	let body = '';
	let markup = '';
	let indent = 1;
	const line = (code: string) => {
		flush();
		body += '\t'.repeat(indent) + code + '\n';
	};
	const flush = () => {
		if (!markup) return;
		const text = markup;
		markup = '';
		line(`out.Raw(${goString(text)})`);
	};
	const raw = (text: string) => {
		markup += text;
	};
	/** Inline JSX values: each placeholder becomes a function rendering to a string. */
	const code = (text: string): string =>
		text.replace(MARKUP, (_, index: string) => {
			const helper = markupHelpers[Number(index)];
			const saved = { body, markup, indent };
			body = '';
			markup = '';
			indent = 1;
			emit(helper.nodes);
			flush();
			const inner = body;
			({ body, markup, indent } = saved);
			return `func() string {\nout := out.New()\n${inner}return out.String()\n}()`;
		});

	const { html: staticAttributes, kinds: attributeKinds } = serializeAttributes(
		[ir, ...markupHelpers.map((helper) => helper.nodes)],
		staticValues,
		error,
	);

	let tagIndex = 0,
		slotIndex = 0;

	/** The struct literal of a child's props, or a merge of its attributes cast to them. */
	function componentProps(n: Pick<Element, 'attributes'>, target: RT, type: string): string {
		const struct = structOf(target)!;
		const generic = n.attributes.some((a) => a.name === undefined || a.name === 'class:list');
		if (generic)
			return `xph.Ptr(xph.Cast[${type}](${code(lowering.attributeProps(n.attributes))}))`;
		const values = new Map(n.attributes.map((a) => [a.name!, a.code]));
		const entries = expressions.structEntries(struct, values, (value, target) => {
			const constant = staticValues.get(value);
			return constant ? expressions.value(constant.value, target, expressions.file) : code(value);
		});
		return '&' + expressions.structLiteral(type, entries);
	}

	function emitComponent(n: Element) {
		if (!n.attributes.length && !n.children.length && isRenderless(n.component!)) return;
		const isSelf = n.component === id;
		const binding = Object.values(options.components ?? {}).find((c) => c.id === n.component);
		const token = isSelf ? self : componentToken(n.component!);
		const target: RT = isSelf
			? props
			: structOf(
					types.model.contractType(
						binding?.props ?? { kind: 'object', fields: {} },
						pascal(n.component!),
					),
				)!;
		const slots = slotContents(
			n,
			(code) => String((code && staticValues.get(code)?.value) ?? 'default'),
			error,
		);
		const attributes = n.attributes.filter((a) => a.name !== 'slot');
		line('{');
		indent++;
		const given: string[] = [];
		for (const { key, nodes, parameters } of slots) {
			const name = `__xph_slot_${slotIndex++}`;
			given.push(`${goString(key)}: ${name}`);
			line(`${name} := func(out *xph.Out, __xph_args []xph.Data) {`);
			indent++;
			for (const [i, parameter] of parameters.entries()) {
				line(
					`${parameter} := xph.Arg[${lowering.slotParameters.get(parameter) ?? 'xph.Data'}](__xph_args, ${i})`,
				);
				line(`_ = ${parameter}`);
			}
			emit(nodes);
			flush();
			indent--;
			line('}');
		}
		const type = `${token}Props`;
		line(
			`render${token}(out, ${componentProps({ ...n, attributes }, target, type)}, ${given.length ? `xph.Slots{${given.join(', ')}}` : 'nil'})`,
		);
		indent--;
		line('}');
	}

	function emitElement(n: Element) {
		const tag = n.tag ? '__xph_tag_' + tagIndex++ : undefined;
		if (tag) {
			line(`${tag} := xph.ElementName(${code(n.tag!)})`);
			line(`out.Raw("<")`);
			line(`out.Raw(${tag})`);
		} else raw('<' + n.name);
		const element = tag ?? goString(n.name);
		const dynamic = mergedAttributes(n.attributes, staticValues);
		if (dynamic) {
			raw(dynamic.slot);
			line(`out.Attributes(${code(lowering.attributeProps(dynamic.merged))}, ${element})`);
		} else
			for (const a of n.attributes) {
				if (staticAttributes.has(a)) raw(staticAttributes.get(a)!);
				else if (tag || !attributeKinds.has(a))
					line(`out.Attribute(${goString(a.name!)}, ${element}, ${code(a.code)})`);
				else
					line(
						`out.${stringValues.has(a.code!) ? 'AttrString' : 'Attr'}(${goString(a.name!)}, ${attributeKinds.get(a)}, ${element}, ${code(a.code)})`,
					);
			}
		raw('>');
		if (n.html) line(`out.HTML(${code(n.html)})`);
		else emit(n.children);
		if (tag) {
			line(`if !xph.IsVoid(${tag}) {`);
			indent++;
			line(`out.Raw("</")`);
			line(`out.Raw(${tag})`);
			line(`out.Raw(">")`);
			indent--;
			line('}');
		} else if (!VOID_ELEMENTS.has(n.name)) raw('</' + n.name + '>');
	}

	function emit(nodes: IR[]) {
		for (const n of nodes) {
			switch (n.kind) {
				case 'text':
					raw(n.value);
					break;
				case 'expression':
					if (staticValues.has(n.code)) raw(escapeHTML(staticValues.get(n.code)!.value));
					else line(`out.${stringValues.has(n.code) ? 'TextString' : 'Text'}(${code(n.code)})`);
					break;
				case 'branch':
					if (staticValues.has(n.test)) {
						emit(staticValues.get(n.test)!.value ? n.yes : n.no);
						break;
					}
					line(`if ${code(n.test)} {`);
					indent++;
					emit(n.yes);
					flush();
					indent--;
					if (hasWork(n.no, staticValues)) {
						line('} else {');
						indent++;
						emit(n.no);
						flush();
						indent--;
					}
					line('}');
					break;
				case 'loop':
					line(`for __xph_index, ${n.item} := range ${code(n.value)} {`);
					indent++;
					line(`_ = ${n.item}`);
					if (n.index) line(`${n.index} := float64(__xph_index)`);
					else line('_ = __xph_index');
					if (n.index) line(`_ = ${n.index}`);
					emit(n.children);
					flush();
					indent--;
					line('}');
					break;
				case 'slot': {
					const name = n.name ? String(staticValues.get(n.name)?.value ?? 'default') : 'default';
					if (hasWork(n.children, staticValues)) {
						line(`if !slots.Render(out, ${goString(name)}, nil) {`);
						indent++;
						emit(n.children);
						flush();
						indent--;
						line('}');
					} else line(`slots.Render(out, ${goString(name)}, nil)`);
					break;
				}
				case 'statement':
					line(code(n.code));
					break;
				case 'shared': {
					const token = componentToken(n.component);
					const contract = options.components?.[n.name]?.props;
					const target = structOf(
						types.model.contractType(
							contract ?? { kind: 'object', fields: {} },
							pascal(n.component),
						),
					)!;
					line('{');
					indent++;
					line(
						`${n.binding} := server${token}(out.Context(), ${componentProps(n, target, `${token}Props`)})`,
					);
					line(`_ = ${n.binding}`);
					emit(n.children);
					flush();
					indent--;
					line('}');
					break;
				}
				case 'element':
					if (n.fragment) {
						if (n.html !== undefined) line(`out.HTML(${code(n.html)})`);
						else emit(n.children);
					} else if (n.component) emitComponent(n);
					else emitElement(n);
					break;
				case 'slot-callback':
					// Validated by the compiler: callbacks are only slot content.
					break;
			}
		}
	}

	emit(ir);
	flush();

	// The file.
	const split = block ? splitImports(block.code) : { imports: [], spans: [], code: '' };
	const imports = [`xph ${goString(RUNTIME)}`];
	for (const spec of split.imports) {
		// The runtime is already imported as xph.
		if (isRuntimeImport(spec)) continue;
		if (!imports.includes(spec)) imports.push(spec);
	}
	let go = `// Code generated by xph from ${id}.xph. DO NOT EDIT.\n\npackage ${PACKAGE_TOKEN}\n\n`;
	go += `import (\n${imports.map((spec) => '\t' + spec + '\n').join('')})\n\n`;
	go += structDecl(types, props, `${self}Props`, true);
	if (hasServer) go += structDecl(types, server, `${self}Server`, false);
	for (const declaration of expressions.statics.values()) go += declaration + '\n\n';
	if (hasServer) {
		go += `func server${self}(ctx xph.Context, props *${self}Props) ${self}Server {\n`;
		if (ctx.result.shared) go += `\tdefer xph.InComponent(${goString(id)})\n`;
		go += `\ttype Props = ${self}Props\n\ttype Server = ${self}Server\n`;
		if (block) {
			// The markers let xph lsp splice an edited block into the generated file; the line
			// directive points compiler errors in the block at the component.
			const before = ctx.source.slice(0, block.contentStart);
			const sourceLine = before.split('\n').length;
			const column = block.contentStart - before.lastIndexOf('\n');
			// Its own scope lets the block declare a variable named ctx.
			go += `\t{\n\t${SERVER_BLOCK_START}\n//line ${SOURCE_TOKEN}:${sourceLine}:${column}\n${split.code}\n${RESTORE}\n\t${SERVER_BLOCK_END}\n\t}\n}\n\n`;
		} else go += '\tpanic("unreachable")\n}\n\n';
	}
	if (!ctx.result.shared) {
		go += `func render${self}(out *xph.Out, props *${self}Props, slots xph.Slots) {\n`;
		go += `\tdefer xph.InComponent(${goString(id)})\n`;
		if (hasServer) go += `\tserver := server${self}(out.Context(), props)\n\t_ = server\n`;
		go += body;
		go += '}\n\n';
		go += `// ${self} is the \`${id}\` component.\nvar ${self} = xph.Component[${self}Props]{ID: ${goString(id)}, RenderInto: render${self}}\n`;
	}
	go = go.replaceAll(SELF, self);
	// After the block, positions are the generated file's own again.
	const at = go.indexOf(RESTORE);
	if (at >= 0)
		go =
			go.slice(0, at) +
			`//line ${moduleName(id)}.xph.go:${go.slice(0, at).split('\n').length + 1}` +
			go.slice(at + RESTORE.length);
	return go;
}

const RESTORE = '//xph:restore-line';

/**
 * A struct declaration. `data` structs (props) convert to and from JSON through the runtime,
 * which keeps key order and checks required fields and enum values.
 */
export function structDecl(
	types: GoExpressions['types'],
	rt: Extract<RT, { k: 'local' }> | Extract<RT, { k: 'struct' }>,
	name: string,
	data: boolean,
): string {
	const struct = structOf(rt)!;
	const fields = types.fields(struct);
	const extra = types.extra(struct);
	return goStruct(
		name,
		fields.map((f) => ({ ident: f.ident, json: f.json, type: f.type, optional: f.optional })),
		extra && { ident: extra.ident, type: extra.type },
		data,
	);
}

/** A struct type, with JSON methods for data structs. */
export function goStruct(
	name: string,
	fields: { ident: string; json: string; type: string; optional: boolean }[],
	extra: { ident: string; type: string } | undefined,
	data: boolean,
): string {
	let code = `type ${name} struct {\n`;
	// Every struct keeps its JSON names, so the runtime converts any of them to data with the
	// declared keys; only data structs get JSON methods. Server methods are no data.
	for (const f of fields)
		code += f.type.startsWith('func(')
			? `\t${f.ident} ${f.type}\n`
			: `\t${f.ident} ${f.type} \`json:${goString(f.json + (f.optional ? ',omitempty' : ''))}\`\n`;
	if (extra)
		code += `\t// ${extra.ident} holds the keys of the index signature.\n\t${extra.ident} ${extra.type} \`json:"-" xph:"extra"\`\n`;
	code += '}\n\n';
	if (data) code += jsonMethods(name);
	return code;
}

/** MarshalJSON and UnmarshalJSON through the runtime's conversions. */
export function jsonMethods(name: string, marshal = true): string {
	let code = '';
	if (marshal)
		code += `// MarshalJSON encodes the value as xph does, keeping key order.\nfunc (v ${name}) MarshalJSON() ([]byte, error) { return xph.EncodeJSON(v) }\n\n`;
	code += `// UnmarshalJSON decodes the value, checking required fields and allowed values.\nfunc (v *${name}) UnmarshalJSON(data []byte) error { return xph.DecodeJSON(data, v) }\n\n`;
	return code;
}
