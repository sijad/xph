export default {
	target: 'php',
	srcDir: 'src',
	outDir: 'app/dist',
	assetBase: '/dist/assets/',
	php: {
		languageServer: {
			command: 'intelephense',
			args: ['--stdio'],
			settings: {
				intelephense: {
					environment: { phpVersion: '8.0.0' },
				},
			},
		},
	},
};
