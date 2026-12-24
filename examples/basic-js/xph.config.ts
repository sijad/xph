import react from 'xph/react';

// `pnpm build` compiles these components into JavaScript modules in dist/.
export default {
	target: 'js',
	renderers: [react()],
	srcDir: 'components',
	outDir: 'dist',
	assetBase: '/assets/',
};
