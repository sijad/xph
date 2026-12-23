import preact from 'xph/preact';
import react from 'xph/react';
import svelte from 'xph/svelte';
import vue from 'xph/vue';

export default {
	target: 'js',
	renderers: [
		react({ include: '**/react/*' }),
		preact({ include: '**/preact/*' }),
		vue({ appEntrypoint: 'components/vue/app.ts' }),
		svelte(),
	],
	srcDir: 'components',
	outDir: 'dist',
	assetBase: '/assets/',
};
