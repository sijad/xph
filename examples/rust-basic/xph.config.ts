// build.rs compiles these components into cargo's OUT_DIR, so there is no outDir here.
export default {
	target: 'rust',
	srcDir: 'components',
	assetBase: '/assets/',
};
