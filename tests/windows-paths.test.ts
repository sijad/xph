import { expect, it } from 'vitest';
import { compile } from '../packages/xph/src/index.js';

// TypeScript requests a root file with `/` separators even when it was given a Windows path, so a
// component compiled under a backslash filename must still be found and checked like any other.
const messages = async (source: string, filename: string) =>
	(await compile(source, { filename })).diagnostics.map((d) => d.message);

it('type-checks a component whose filename uses backslash separators', async () => {
	const source =
		'---\nexport interface Props { title: string }\n---\n<p>{props.title.toFixed()}</p>';
	const expected = await messages(source, '/proj/src/A.xph');
	expect(expected[0]).toMatch(/^Property 'toFixed' does not exist/);
	expect(await messages(source, 'C:\\proj\\src\\A.xph')).toEqual(expected);
});

it('resolves a computed contract for a component whose filename uses backslash separators', async () => {
	const source =
		"---\ntype Base = { title: string; count: number };\nexport type Props = Pick<Base, 'title'>;\n---\n<p>{props.title.toFixed()}</p>";
	const expected = await messages(source, '/proj/src/A.xph');
	expect(expected[0]).toMatch(/^Property 'toFixed' does not exist/);
	expect(await messages(source, 'C:\\proj\\src\\A.xph')).toEqual(expected);
});
