import { attributeKind, escapeHTML, staticAttribute } from '../static-html.js';
import type { CompileContext } from '../context.js';
import type { MarkupHelper } from '../lower.js';
import type { ServerBlock } from '../source.js';
import type { IR } from '../types.js';
import type { RustExpressions } from './expressions.js';
import type { RustLowering } from './lower.js';
import { SERDE_DERIVE, serdeFieldAttributes, structData, structToData } from './data.js';
import {
	componentStruct,
	contractType,
	hasDefault,
	moduleName,
	pascal,
	rustString,
	structOf,
	type RT,
} from './types.js';

type Element = Extract<IR, { kind: 'element' }>;

const MARKUP = /__xph_markup_(\d+)__/g;
const SERVER_FN = '__xph_server';
/** Comments around the `<script is:server>` code in a generated module. */
export const SERVER_BLOCK_START = '// <xph:server>';
export const SERVER_BLOCK_END = '// </xph:server>';

/**
 * Emit a component module: `Props` (and `Server`) structs, a `render_into` function that
 * writes HTML to an `xph::Out`, and a unit struct implementing `xph::Component`.
 * Shared types are written as placeholders that linking resolves.
 */
export function emitRust(
	ctx: CompileContext,
	ir: IR[],
	lowering: RustLowering,
	expressions: RustExpressions,
	block: ServerBlock | undefined,
	id: string,
): string {
	const { options, error } = ctx;
	const { staticValues, types } = expressions;
	const markupHelpers: MarkupHelper[] = lowering.markupHelpers;
	const isRenderless = (component: string) =>
		Object.values(options.components ?? {}).some((c) => c.id === component && c.renderless);
	const props = expressions.props;
	const server = expressions.server;
	const hasServer = !!block || server.of.fields.length > 0;
	const serverLifetime = server.of.fields.some((f) => f.rt.k === 'fn');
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
		line(`out.raw(${rustString(text)});`);
	};
	const raw = (text: string) => {
		markup += text;
	};
	/** Inline JSX values: each placeholder becomes a block rendering to a String. */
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
			return `({ let mut out = ::xph::Out::new();\n${inner}out.into_string() })`;
		});

	const staticAttributes = new WeakMap<object, string>();
	const attributeKinds = new WeakMap<object, number>();
	function validateStaticAttributes(nodes: IR[]) {
		for (const n of nodes) {
			if (n.kind === 'element') {
				if (
					!n.component &&
					!n.tag &&
					!n.attributes.some((a) => a.name === undefined || a.name === 'class:list')
				) {
					for (const a of n.attributes) {
						const constant = staticValues.get(a.code);
						try {
							attributeKinds.set(a, attributeKind(a.name!));
							if (constant)
								staticAttributes.set(a, staticAttribute(a.name!, constant.value, n.name));
						} catch (e) {
							if (constant) error((e as Error).message, a.start ?? n.start, a.end ?? n.end);
						}
					}
				}
				validateStaticAttributes(n.children);
			} else if (n.kind === 'branch') {
				validateStaticAttributes(n.yes);
				validateStaticAttributes(n.no);
			} else if (n.kind !== 'text' && n.kind !== 'expression' && n.kind !== 'statement')
				validateStaticAttributes(n.children);
		}
	}
	validateStaticAttributes(ir);
	for (const helper of markupHelpers) validateStaticAttributes(helper.nodes);

	const hasWork = (nodes: IR[]): boolean =>
		nodes.some((node) => {
			if (node.kind === 'text') return node.value !== '';
			if (node.kind === 'expression' && staticValues.has(node.code))
				return escapeHTML(staticValues.get(node.code)!.value) !== '';
			if (node.kind === 'element' && node.fragment && node.html === undefined)
				return hasWork(node.children);
			return true;
		});

	let tagIndex = 0,
		slotIndex = 0;

	/** The struct literal of a child's props, or a JSON merge cast to them. */
	function componentProps(n: Element, target: RT, path: string): string {
		const struct = structOf(target)!;
		const generic = n.attributes.some((a) => a.name === undefined || a.name === 'class:list');
		if (generic) return `::xph::cast::<${path}>(&${lowering.attributeProps(n.attributes)})?`;
		const values = new Map(n.attributes.map((a) => [a.name!, a.code]));
		const fields = types.fields(struct);
		const valueCode = (value: string, target: RT) => {
			const constant = staticValues.get(value);
			return constant ? expressions.value(constant.value, target, ctxNode) : code(value);
		};
		const entries = fields.map((f) => {
			const target = f.optional ? { k: 'option' as const, of: f.rt } : f.rt;
			const value = values.get(f.json);
			if (value === undefined)
				return `${f.rust}: ${target.k === 'option' ? 'None' : 'Default::default()'}`;
			return `${f.rust}: ${valueCode(value, target)}`;
		});
		// Undeclared attributes are index-signature keys, as they are PHP array keys.
		const extra = types.extra(struct);
		if (extra)
			entries.push(
				`${extra.rust}: ::xph::IndexMap::from([${[...values]
					.filter(([name]) => !fields.some((f) => f.json === name))
					.map(
						([name, value]) => `(String::from(${rustString(name)}), ${valueCode(value, extra.rt)})`,
					)
					.join(', ')}])`,
			);
		return `${path} { ${entries.join(', ')} }`;
	}
	// Static prop values need a node only to report errors at.
	const ctxNode = expressions.file;

	function emitComponent(n: Element) {
		if (!n.attributes.length && !n.children.length && isRenderless(n.component!)) return;
		const self = n.component === id;
		const binding = Object.values(options.components ?? {}).find((c) => c.id === n.component);
		const module = self ? 'self' : `super::${moduleName(n.component!)}`;
		const target: RT = self
			? props
			: structOf(
					contractType(binding?.props ?? { kind: 'object', fields: {} }, pascal(n.component!)),
				)!;
		const groups = new Map<string, IR[]>();
		for (const child of n.children) {
			const assignment =
				child.kind === 'element' ? child.attributes.find((a) => a.name === 'slot') : undefined;
			const key = assignment
				? String(staticValues.get(assignment.code)?.value ?? 'default')
				: 'default';
			const children = groups.get(key) ?? [];
			const content =
				child.kind === 'element'
					? { ...child, attributes: child.attributes.filter((a) => a.name !== 'slot') }
					: child;
			children.push(
				...(content.kind === 'element' && content.fragment && content.html === undefined
					? content.children
					: [content]),
			);
			groups.set(key, children);
		}
		const attributes = n.attributes.filter((a) => a.name !== 'slot');
		line('{');
		indent++;
		const slots: string[] = [];
		for (const [key, children] of groups) {
			const callbacks = children.filter((c) => c.kind === 'slot-callback');
			if (
				callbacks.length &&
				(callbacks.length !== 1 ||
					children.some(
						(c) => c.kind !== 'slot-callback' && !(c.kind === 'text' && !c.value.trim()),
					))
			) {
				error('A slot callback cannot be combined with other content in the same slot.', n.start);
				continue;
			}
			const callback = callbacks[0]?.kind === 'slot-callback' ? callbacks[0] : undefined;
			const name = `__xph_slot_${slotIndex++}`;
			slots.push(`(${rustString(key)}, &${name} as &::xph::SlotFn<'_>)`);
			line(
				`let ${name} = |out: &mut ::xph::Out, __xph_args: &[::xph::Data]| -> ::xph::Result<()> {`,
			);
			indent++;
			for (const [i, parameter] of (callback?.parameters ?? []).entries())
				line(
					`let ${parameter}: ${lowering.slotParameters.get(parameter) ?? '::xph::Data'} = ::xph::arg(__xph_args, ${i})?;`,
				);
			emit(callback ? callback.children : children);
			line('Ok(())');
			indent--;
			line('};');
		}
		const call = self ? 'render_into' : `${module}::render_into`;
		const path = self ? 'Props' : `${module}::Props`;
		line(
			`${call}(&${componentProps({ ...n, attributes }, target, path)}, &${slots.length ? `::xph::Slots::new(&[${slots.join(', ')}])` : '::xph::Slots::NONE'}, out)?;`,
		);
		indent--;
		line('}');
	}

	function emitElement(n: Element) {
		const tag = n.tag ? '__xph_tag_' + tagIndex++ : undefined;
		if (tag) {
			line(`let ${tag} = ::xph::element_name(&(${code(n.tag!)}))?;`);
			line(`out.raw("<");`);
			line(`out.raw(&${tag});`);
		} else raw('<' + n.name);
		const element = tag ? `&${tag}` : rustString(n.name);
		if (n.attributes.some((a) => a.name === undefined || a.name === 'class:list'))
			line(`out.attributes(&${code(lowering.attributeProps(n.attributes))}, ${element})?;`);
		else
			for (const a of n.attributes) {
				if (staticAttributes.has(a)) raw(staticAttributes.get(a)!);
				else if (tag || !attributeKinds.has(a))
					line(`out.attribute(${rustString(a.name!)}, ${element}, &(${code(a.code)}))?;`);
				else
					line(
						`out.attr(${rustString(a.name!)}, ${attributeKinds.get(a)}, ${element}, &(${code(a.code)}))?;`,
					);
			}
		raw('>');
		if (n.html) line(`out.html(&(${code(n.html)}));`);
		else emit(n.children);
		if (tag) {
			line(`if !::xph::is_void(&${tag}) {`);
			indent++;
			line(`out.raw("</");`);
			line(`out.raw(&${tag});`);
			line(`out.raw(">");`);
			indent--;
			line('}');
		} else if (!VOIDS.has(n.name)) raw('</' + n.name + '>');
	}

	function emit(nodes: IR[]) {
		for (const n of nodes) {
			switch (n.kind) {
				case 'text':
					raw(n.value);
					break;
				case 'expression':
					if (staticValues.has(n.code)) raw(escapeHTML(staticValues.get(n.code)!.value));
					else line(`out.text(&(${code(n.code)}));`);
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
					if (hasWork(n.no)) {
						line('} else {');
						indent++;
						emit(n.no);
						flush();
						indent--;
					}
					line('}');
					break;
				case 'loop':
					line(`for (__xph_index, ${n.item}) in (${code(n.value)}).iter().enumerate() {`);
					indent++;
					if (n.index) line(`let ${n.index} = __xph_index as f64;`);
					emit(n.children);
					flush();
					indent--;
					line('}');
					break;
				case 'slot': {
					const name = n.name ? String(staticValues.get(n.name)?.value ?? 'default') : 'default';
					if (hasWork(n.children)) {
						line(`if !slots.render(out, ${rustString(name)}, &[])? {`);
						indent++;
						emit(n.children);
						flush();
						indent--;
						line('}');
					} else line(`slots.render(out, ${rustString(name)}, &[])?;`);
					break;
				}
				case 'statement':
					line(code(n.code));
					break;
				case 'element':
					if (n.fragment) {
						if (n.html !== undefined) line(`out.html(&(${code(n.html)}));`);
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

	// Module source.
	const name = componentStruct(id);
	let rust = `// Generated by xph from ${id}.xph. Do not edit.\n`;
	rust +=
		'#![allow(unused_variables, unused_mut, unused_parens, unused_braces, unreachable_code, clippy::all)]\n\n';
	rust += structDecl(types, props, 'Props', true, !!options.rust?.serde);
	if (hasServer) rust += structDecl(types, server, serverLifetime ? "Server<'a>" : 'Server', false);
	for (const declaration of expressions.statics.values()) rust += declaration + '\n\n';
	if (hasServer) {
		const lt = serverLifetime ? "<'a>" : '';
		rust += `#[allow(clippy::needless_return)]\nfn ${SERVER_FN}${lt}(props: &${lt ? "'a " : ''}Props) -> ${serverLifetime ? "Server<'a>" : 'Server'} {\n`;
		rust += `\t#[allow(unused_imports)]\n\tuse super::types;\n`;
		// The markers let xph lsp splice an edited block into the generated module.
		rust += block
			? `\t${SERVER_BLOCK_START}\n${block.code}\n\t${SERVER_BLOCK_END}\n}\n\n`
			: '\tunreachable!()\n}\n\n';
	}
	rust += `/// Render the component into \`out\`.\n`;
	rust += `pub fn render_into(props: &Props, slots: &::xph::Slots<'_>, out: &mut ::xph::Out) -> ::xph::Result<()> {\n`;
	rust += `\t(|| -> ::xph::Result<()> {\n`;
	if (hasServer) rust += `\t\tlet server = ${SERVER_FN}(props);\n`;
	rust += body.replace(/^(?=.)/gm, '\t') + '\t\tOk(())\n';
	rust += `\t})().map_err(|error| error.in_component(${rustString(id)}))\n}\n\n`;
	rust += `/// Render the component to HTML.\npub fn render(props: &Props) -> ::xph::Result<::xph::Html> {\n\t<${name} as ::xph::Component>::render(props)\n}\n\n`;
	rust += `/// The \`${id}\` component.\n#[derive(Debug, Clone, Copy, Default)]\npub struct ${name};\n\n`;
	rust += `impl ::xph::Component for ${name} {\n\ttype Props = Props;\n\tconst ID: &'static str = ${rustString(id)};\n\n\tfn render_into(props: &Props, slots: &::xph::Slots<'_>, out: &mut ::xph::Out) -> ::xph::Result<()> {\n\t\trender_into(props, slots, out)\n\t}\n}\n`;
	return rust;
}

const VOIDS = new Set(
	'area base br col embed hr img input link meta param source track wbr'.split(' '),
);

/**
 * A struct declaration. `data` structs (Props) derive `Default` where possible and implement
 * `ToData`/`FromData`; with `serde`, they also derive serde's traits.
 */
export function structDecl(
	types: RustExpressions['types'],
	rt: Extract<RT, { k: 'local' }> | Extract<RT, { k: 'struct' }>,
	name: string,
	data: boolean,
	serde = false,
): string {
	const struct = structOf(rt)!;
	const fields = types.fields(struct, "'a");
	const withSerde = data && serde;
	let code = '';
	if (data)
		code += `#[derive(Debug, Clone, PartialEq${hasDefault(struct) ? ', Default' : ''}${withSerde ? ', ' + SERDE_DERIVE : ''})]\n`;
	if (withSerde) code += '#[serde(crate = "::xph::serde")]\n';
	code += `pub struct ${name} {\n`;
	for (const f of fields) {
		if (withSerde) code += serdeFieldAttributes(f);
		code += `\tpub ${f.rust}: ${f.type},\n`;
	}
	const extra = types.extra(struct, "'a");
	if (extra)
		code += `\t/// Keys of the index signature.\n${withSerde ? '\t#[serde(flatten)]\n' : ''}\tpub ${extra.rust}: ${extra.type},\n`;
	code += '}\n\n';
	if (data) code += `impl ::xph::Value for ${name} {}\n\n` + structData(name, fields, extra);
	// A Server converts to data too, as PHP and Go convert it, for `{...server}` and the like;
	// its methods are no data.
	else
		code += structToData(
			name,
			fields.filter((f) => f.rt.k !== 'fn'),
			extra,
			name.includes("<'a>") ? "<'a>" : '',
		);
	return code;
}
