import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
// @ts-expect-error: a script without types.
import { renderReference } from '../scripts/reference.mjs';

it('renders the reference for the website', async () => {
	const html = renderReference(await readFile('docs/reference.md', 'utf8')).replace(/\s+/g, ' ');
	expect(html).toContain('<h3 id="islands">Islands</h3>');
	expect(html).not.toContain('differences-from-astro');
	expect(html).not.toContain('Livewire');
	expect(html).not.toContain('components-from-packages');
	expect(html).toContain('<strong>Everyone who can open the page can read this data.</strong>');
});

it('renders links in the reference', () => {
	const html = renderReference(
		'# Syntax reference\n\n## Group\n\n### Topic\n\nSee [islands](#islands).\n\n```astro\n<p />\n```',
	);
	expect(html).toContain('See <a href="#islands">islands</a>.');
});
