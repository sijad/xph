import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
// @ts-expect-error: a script without types.
import { renderReference } from '../scripts/reference.mjs';

it('renders the reference for the website', async () => {
	const html = renderReference(await readFile('docs/reference.md', 'utf8')).replace(/\s+/g, ' ');
	expect(html).toContain('<h3 id="islands">Islands</h3>');
	expect(html).toContain('<a href="#islands">islands</a>');
	expect(html).toContain('<a href="#differences-from-astro">vs. Astro</a>');
	expect(html).toContain('<h3 id="differences-from-astro">Differences from Astro</h3>');
	expect(html).not.toContain('Livewire');
	expect(html).toContain('<strong>Everyone who can open the page can read this data.</strong>');
});
