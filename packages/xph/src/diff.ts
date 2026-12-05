/** A unified diff of two texts, with `context` unchanged lines around each change. */
export function unifiedDiff(before: string, after: string, context = 2): string[] {
	const a = before === '' ? [] : before.replace(/\r?\n$/, '').split(/\r?\n/);
	const b = after === '' ? [] : after.replace(/\r?\n$/, '').split(/\r?\n/);
	// Longest common subsequence table; project files are small enough for O(n·m).
	const lcs = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
	const ops: { kind: ' ' | '-' | '+'; line: string }[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) {
			ops.push({ kind: ' ', line: a[i++] });
			j++;
		} else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j]))
			ops.push({ kind: '+', line: b[j++] });
		else ops.push({ kind: '-', line: a[i++] });
	}
	const changed = ops.flatMap((op, index) => (op.kind === ' ' ? [] : [index]));
	const out: string[] = [];
	let shown = -1;
	for (const index of changed) {
		const start = Math.max(index - context, shown + 1);
		if (start > shown + 1 && out.length) out.push('…');
		const end = Math.min(index + context, ops.length - 1);
		for (let k = start; k <= end; k++) {
			if (k <= shown) continue;
			out.push(ops[k].kind + ' ' + ops[k].line);
			shown = k;
		}
	}
	return out;
}
