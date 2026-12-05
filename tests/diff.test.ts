import { describe, expect, it } from 'vitest';
import { unifiedDiff } from '../packages/xph/src/diff.js';

describe('unifiedDiff', () => {
	it('shows insertions with context, separating distant hunks', () => {
		const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n') + '\n';
		const after = ['a', 'x', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'y'].join('\n') + '\n';
		expect(unifiedDiff(before, after)).toEqual([
			'  a',
			'+ x',
			'  b',
			'  c',
			'…',
			'  g',
			'  h',
			'+ y',
		]);
	});

	it('shows a new file as additions', () => {
		expect(unifiedDiff('', 'one\ntwo\n')).toEqual(['+ one', '+ two']);
	});
});
