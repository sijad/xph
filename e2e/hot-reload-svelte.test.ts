import {
	addsTailwindClass,
	hasNoProblems,
	keepsSlots,
	updatesApply,
	updatesInPlace,
} from './hot-reload.js';

// These tests share the page, and run in order.
updatesInPlace('svelte', 'Svelte', 'svelte/Counter.svelte');
keepsSlots('svelte', 'svelte/Dialog.svelte', 'isOpen = $state(false)', 'isOpen = $state(true)');
addsTailwindClass('svelte', 'svelte/Counter.svelte');
updatesApply('svelte', 'svelte/Counter.svelte', 'styles');
hasNoProblems();
