import type * as ts from '../ts.js';
import type { PublicData } from '../public-data.js';
import { TypedLowering } from '../typed/lower.js';
import { isOption } from '../value-types.js';
import { dataLiteral } from './data.js';
import type { Emitted, RustExpressions } from './expressions.js';
import { rustNumber, rustString } from './types.js';

/** Template lowering with Rust code in the IR. */
export class RustLowering extends TypedLowering<Emitted, RustExpressions> {
	protected readonly propsCode = /^::xph::(props|merge|class_props|scoped_class_props)\(/;

	protected override literal(value: unknown): string {
		if (typeof value === 'string') return rustString(value);
		if (typeof value === 'number') return rustNumber(value);
		if (typeof value === 'boolean') return String(value);
		if (value === null || value === undefined) return '::xph::Undefined';
		return dataLiteral(value);
	}

	/** Rust values hold only what their types declare. */
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? this.data(this.typed.typed(data.node).code)
				: `::xph::public_object([${data.entries
						.map(
							(entry) =>
								`(${rustString(entry.key)}, ${value(entry.value)}, ${entry.optional || !entry.nullable})`,
						)
						.join(', ')}])`;
		return `::xph::json(&${value(data)})`;
	}

	protected data(code: string) {
		return `::xph::to_data(&(${code}))`;
	}
	protected text(value: string) {
		return rustString(value);
	}
	protected entry(name: string, data: string) {
		return `(${rustString(name)}, ${data})`;
	}
	protected constantEntry(name: string, value: string | true) {
		return this.entry(
			name,
			`::xph::Data::from(${typeof value === 'string' ? rustString(value) : 'true'})`,
		);
	}
	protected group(entries: string[]) {
		return `::xph::props([${entries.join(', ')}])`;
	}
	protected spreadGroup(code: string) {
		return `::xph::object(${this.data(code)})?`;
	}
	protected merge(groups: string[], classList: boolean, scopedClass?: string) {
		const list = `[${groups.join(', ')}]`;
		if (classList && scopedClass !== undefined)
			return `::xph::scoped_class_props(${rustString(scopedClass)}, ${list})`;
		if (classList || scopedClass !== undefined) return `::xph::class_props(${list})`;
		return groups.length ? `::xph::merge(${list})` : '::xph::Props::new()';
	}
	protected classList(data: string, object: boolean) {
		return `::xph::class_list(&${data}, ${object})`;
	}
	protected dataList(items: string[]) {
		return `::xph::Data::List(vec![${items.join(', ')}])`;
	}
	protected chooseData(test: string, yes: string, no?: string) {
		return `(if ${test} { ${this.data(yes)} } else { ${no === undefined ? '::xph::Data::Null' : this.data(no)} })`;
	}
	/** A borrowed Vec; a narrowed Option is unwrapped first. */
	protected loopItems(items: Emitted) {
		if (isOption(items.rt)) return `::xph::narrow(&(${items.code}))?`;
		return items.place ? `&(${items.code})` : items.code;
	}

	protected override logicalTest(n: ts.BinaryExpression) {
		const left = this.typed.typed(n.left);
		const value = '__xph_logical_' + n.getStart();
		return {
			setup: [`let ${value} = ${left.str ? left.code : this.typed.borrowable(left)};`],
			test: `::xph::truthy(&${value})`,
			value,
		};
	}
}
