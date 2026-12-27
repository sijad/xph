import {
	addsTailwindClass,
	hasNoProblems,
	keepsNestedState,
	keepsSlots,
	startsOverWithHooks,
	updatesInPlace,
} from './hot-reload.js';

// These tests share the page, and run in order.
updatesInPlace('preact', 'Preact', 'preact/Counter.tsx');
startsOverWithHooks('preact', 'Preact', 'preact/hooks');
keepsNestedState('preact', 'Preact', 'preact/Counter.tsx');
keepsSlots('preact', 'preact/Dialog.tsx', 'useState(open)', 'useState(!open)');
addsTailwindClass('preact', 'preact/Counter.tsx');
hasNoProblems();
