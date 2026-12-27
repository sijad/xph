import type * as ts from '../ts.js';
import type { PublicData } from '../public-data.js';
import type { TypedValue } from '../typed/expressions.js';
import { TypedLowering } from '../typed/lower.js';
import { isOption } from '../value-types.js';
import { dataLiteral, type GoExpressions } from './expressions.js';
import { goNumber, goString } from './types.js';

/** Template lowering with Go code in the IR. */
export class GoLowering extends TypedLowering<TypedValue, GoExpressions> {
	protected readonly propsCode = /^xph\.(PropsOf|Merge|ClassProps|ScopedClassProps)\(/;

	protected override literal(value: unknown): string {
		if (typeof value === 'string') return goString(value);
		if (typeof value === 'number') return goNumber(value);
		if (typeof value === 'boolean') return String(value);
		if (value === null || value === undefined) return 'xph.Undefined{}';
		return dataLiteral(value);
	}

	/** Go values hold only what their types declare. */
	protected override publicJSON(data: PublicData): string {
		const value = (data: PublicData): string =>
			data.kind === 'value'
				? this.data(this.typed.typed(data.node).code)
				: `xph.PublicObject(${data.entries
						.map(
							(entry) =>
								`xph.Public(${goString(entry.key)}, ${value(entry.value)}, ${entry.optional || !entry.nullable})`,
						)
						.join(', ')})`;
		const code = `xph.PublicJSON(${value(data)})`;
		this.typed.stringValues.add(code);
		return code;
	}

	protected data(code: string) {
		return `xph.ToData(${code})`;
	}
	protected text(value: string) {
		return goString(value);
	}
	protected entry(name: string, data: string) {
		return `xph.P(${goString(name)}, ${data})`;
	}
	protected constantEntry(name: string, value: string | true) {
		return this.entry(name, typeof value === 'string' ? goString(value) : 'true');
	}
	protected group(entries: string[]) {
		return `xph.PropsOf(${entries.join(', ')})`;
	}
	protected spreadGroup(code: string) {
		return `xph.Object(${this.data(code)})`;
	}
	protected merge(groups: string[], classList: boolean, scopedClass?: string) {
		const list = groups.join(', ');
		if (classList && scopedClass !== undefined)
			return `xph.ScopedClassProps(${goString(scopedClass)}, ${list})`;
		if (classList || scopedClass !== undefined) return `xph.ClassProps(${list})`;
		return groups.length ? `xph.Merge(${list})` : 'xph.Props{}';
	}
	protected classList(data: string, object: boolean) {
		return `xph.ClassList(${data}, ${object})`;
	}
	protected dataList(items: string[]) {
		return `[]xph.Data{${items.join(', ')}}`;
	}
	protected chooseData(test: string, yes: string, no = 'nil') {
		return `func() xph.Data { if ${test} { return ${this.data(yes)} }; return ${this.data(no)} }()`;
	}
	/** A narrowed optional is dereferenced first. */
	protected loopItems(items: TypedValue) {
		return isOption(items.rt) ? `xph.Narrow(${items.code})` : undefined;
	}

	protected override logicalTest(n: ts.BinaryExpression) {
		const left = this.typed.typed(n.left);
		const value = '__xph_logical_' + n.getStart();
		// A constant left operand folds the branch, so the local would go unread, which
		// Go rejects.
		const constant = this.typed.staticValue(n.left);
		return {
			setup: constant ? [] : [`${value} := ${left.code}`],
			test: left.rt.k === 'bool' ? value : `xph.Truthy(${value})`,
			value,
		};
	}
}
