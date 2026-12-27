import { resolve } from 'node:path';
import { runs, testServerBlocks, type ServerBlockCase } from './fixtures/server-blocks.js';

const testCase: ServerBlockCase = {
	target: 'rust',
	available: runs('cargo', '--version') && runs('rust-analyzer', '--version'),
	config: { outDir: 'src/views', rust: { languageServer: { command: 'rust-analyzer' } } },
	files: {
		'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
		'src/main.rs': 'mod views;\n\nfn main() {}\n',
	},
	valid: '  Server { length: 1.0 }',
	completion: {
		block: '  let x = HashMa|;\n  Server { length: 1.0 }',
		label: /^HashMap\(use std::collections/,
		expected: '  use std::collections::HashMap;\n\n  let x = HashMap;\n  Server { length: 1.0 }',
	},
	missing: {
		block: '  let m: HashMap<String, String> = Default::default();\n  Server { length: 1.0 }',
		at: 'HashMap',
		title: /^Import `std::collections::HashMap`/,
		expected:
			'  use std::collections::HashMap;\n\n  let m: HashMap<String, String> = Default::default();\n  Server { length: 1.0 }',
	},
	extract: {
		title: /Extract into variable/,
		expected: '  let var_name = 1 + 2;\n  let x = var_name;\n',
	},
	error: { block: '  Server { length: "a" }', message: /expected f64/, at: '"a"' },
	settings: {
		block: '  Server { length: crate::extra() }',
		settings: { 'rust-analyzer': { cargo: { features: ['extra'] } } },
		files: {
			'Cargo.toml': `[package]\nname = "app"\nversion = "0.0.0"\nedition = "2024"\n\n[features]\nextra = []\n\n[dependencies]\nxph = { path = ${JSON.stringify(resolve('packages/xph-rust'))} }\n`,
			'src/main.rs':
				'mod views;\n\n#[cfg(feature = "extra")]\npub fn extra() -> f64 {\n    1.0\n}\n\n#[cfg(not(feature = "extra"))]\npub fn extra() -> bool {\n    true\n}\n\nfn main() {}\n',
		},
	},
};

testServerBlocks(testCase);
