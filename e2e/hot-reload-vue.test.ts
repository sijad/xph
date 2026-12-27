import { expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	addsTailwindClass,
	button,
	count,
	edit,
	hasNoProblems,
	isKept,
	keepsSlots,
	page,
	root,
	updates,
	updatesApply,
	updatesInPlace,
} from './hot-reload.js';

// These tests share the page, and run in order.
updatesInPlace('vue', 'Vue', 'vue/Counter.vue');

it('starts a Vue component over when its script changes, also in a new import', async () => {
	await page.locator('#vue button').click();
	const before = await count('vue');
	expect(before).toBeGreaterThan(7);
	await writeFile(join(root, 'components/vue/step.ts'), 'export const step = 2;\n');
	const undo = await edit('vue/Counter.vue', (source) =>
		source
			.replace(
				"import { ref } from 'vue';",
				"import { computed, ref } from 'vue';\nimport { step } from './step';",
			)
			.replace('const n = ref(props.count);', '$&\nconst twice = computed(() => n.value * step);')
			.replace('Vue {{ n }}', 'Vue {{ twice }}'),
	);
	await button('vue', 'Vue 14');
	await writeFile(join(root, 'components/vue/step.ts'), 'export const step = 3;\n');
	await button('vue', 'Vue 21');
	await undo();
	await button('vue', 'Vue 7');
	expect(await isKept()).toBe(true);
});

keepsSlots('vue', 'vue/Dialog.vue', 'isOpen = ref(false)', 'isOpen = ref(true)');

it('gives islands that have not loaded yet their new code', async () => {
	expect(await page.locator('#visible [data-status]').innerText()).toBe('waiting');
	const undo = await edit('vue/Label.vue', (s) => s.replace('</output>', '!</output>'));
	await page.locator('#load output:text-is("load!")').waitFor();
	expect(await page.locator('#visible [data-status]').innerText()).toBe('waiting');
	await page.locator('#visible .island').scrollIntoViewIfNeeded();
	await page.locator('#visible output:text-is("visible!")').waitFor();
	await undo();
	await page.locator('#load output:text-is("load")').waitFor();
	expect(await isKept()).toBe(true);
});

it('swaps the styles of an island and keeps its state', async () => {
	await page.locator('#vue button').click();
	const text = await page.locator('#vue button').innerText();
	updates.length = 0;
	await edit('vue/Counter.vue', (s) =>
		s.replace(/(<style[^>]*>)/, '$1\nbutton { color: rgb(1, 2, 3) !important; }'),
	);
	await page.waitForFunction(
		() => getComputedStyle(document.querySelector('#vue button')!).color === 'rgb(1, 2, 3)',
	);
	expect(await page.locator('#vue button').innerText()).toBe(text);
	expect(updates).toEqual(['styles']);
	expect(await isKept()).toBe(true);
});

addsTailwindClass('vue', 'vue/Counter.vue');
updatesApply('vue', 'vue/Counter.vue', 'styles');
hasNoProblems();
