import type { CompileContext } from '../context.js';
import type { MarkupHelper } from '../lower.js';
import type { IR } from '../types.js';
import { jsLiteral } from './expressions.js';
import { attributeProps } from './lower.js';

type Element = Extract<IR, { kind: 'element' }>;

/**
 * The component as a JavaScript function `($, props, server, slots) => html`. `at` follows the
 * source range being rendered, so a failure can be reported there.
 */
export function emitJS(ctx: CompileContext, ir: IR[], helpers: MarkupHelper[], id: string): string {
	const body = (nodes: IR[]) =>
		`{ let out = '', at = [0, 1]; try { ${emit(nodes)} return out; } catch (error) { throw $.failed(error, ${jsLiteral(id)}, at); } }`;
	const at = (n: { start?: number; end?: number }) => `at = [${n.start}, ${n.end}];`;

	function component(n: Element): string {
		// Group children by slot name; an unnamed Fragment contributes its children directly.
		const groups = new Map<string, IR[]>();
		for (const child of n.children) {
			let key = '"default"';
			let content = [child];
			if (child.kind === 'element') {
				key = child.attributes.find((a) => a.name === 'slot')?.code ?? key;
				content =
					child.fragment && child.html === undefined
						? child.children
						: [{ ...child, attributes: child.attributes.filter((a) => a.name !== 'slot') }];
			}
			groups.set(key, [...(groups.get(key) ?? []), ...content]);
		}
		const slots = [...groups].map(([key, children]) => {
			const callback = children.find((c) => c.kind === 'slot-callback');
			if (
				callback &&
				children.some((c) => c !== callback && !(c.kind === 'text' && !c.value.trim()))
			)
				ctx.error(
					'A slot callback cannot be combined with other content in the same slot.',
					n.start,
				);
			return `[${key}]: (${callback?.parameters.join(', ') ?? ''}) => ${body(callback?.children ?? children)}`;
		});
		return `${at(n)} out += $.render(${jsLiteral(n.component)}, ${attributeProps(n.attributes)}, {${slots.join(', ')}});`;
	}

	function element(n: Element): string {
		const tag = n.tag ? `$.elementName(${n.tag})` : jsLiteral(n.name);
		const merged = n.attributes.some((a) => a.name === undefined || a.name === 'class:list');
		const attributes = merged
			? `out += $.attributes(${attributeProps(n.attributes)}, tag);`
			: n.attributes
					.map(
						(a) =>
							`${a.start === undefined ? '' : at(a)} out += $.attribute(${jsLiteral(a.name)}, ${a.code}, tag);`,
					)
					.join(' ');
		const content = n.html ? `out += $.raw(${n.html});` : emit(n.children);
		return `{ ${at(n)} const tag = ${tag}; out += '<' + tag; ${attributes} out += '>'; ${content} out += $.close(tag); }`;
	}

	function emit(nodes: IR[]): string {
		return nodes
			.map((n): string => {
				switch (n.kind) {
					case 'text':
						return `out += ${jsLiteral(n.value)};`;
					case 'expression':
						return `${at(n)} out += $.escape(${n.code});`;
					case 'statement':
						return `${at(n)} ${n.code}`;
					case 'branch':
						return `${at(n)} if (${n.test}) { ${emit(n.yes)} } else { ${emit(n.no)} }`;
					case 'loop':
						return `${at(n)} for (const [${n.index ?? '__xph_index'}, ${n.item}] of (${n.value}).entries()) { ${emit(n.children)} }`;
					case 'slot': {
						const name = n.name ?? '"default"';
						return `${at(n)} if (slots[${name}]) out += slots[${name}](); else { ${emit(n.children)} }`;
					}
					case 'slot-callback':
						return '';
					case 'element':
						if (n.component) return component(n);
						if (!n.fragment) return element(n);
						return n.html === undefined ? emit(n.children) : `${at(n)} out += $.raw(${n.html});`;
				}
			})
			.join('\n');
	}

	const functions = helpers.map(
		(helper) => `function ${helper.name}(${helper.parameters.join(', ')}) ${body(helper.nodes)}`,
	);
	return `($, props, server, slots) => { ${functions.join('\n')}\n return (() => ${body(ir)})(); }`;
}
