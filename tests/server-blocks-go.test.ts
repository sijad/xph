import { resolve } from 'node:path';
import {
	runs,
	testServerBlocks,
	testServerBlockSettings,
	type ServerBlockCase,
} from './fixtures/server-blocks.js';

const testCase: ServerBlockCase = {
	target: 'go',
	available: runs('go', 'version') && runs('gopls', 'version'),
	config: { outDir: 'views', go: { languageServer: { command: 'gopls' } } },
	files: {
		'go.mod': `module app\n\ngo 1.24\n\nrequire github.com/sijad/xph/packages/xph-go v0.0.0\n\nreplace github.com/sijad/xph/packages/xph-go => ${JSON.stringify(resolve('packages/xph-go'))}\n`,
		'main.go': 'package main\n\nimport _ "app/views"\n\nfunc main() {}\n',
	},
	valid: '  return Server{Length: 1}',
	completion: {
		block: '  x := strings.ToUpp|\n  return Server{Length: float64(len(x))}',
		label: /^ToUpper$/,
		expected:
			'  import "strings"\n\n  x := strings.ToUpper(${1:})\n  return Server{Length: float64(len(x))}',
	},
	missing: {
		block:
			'  import "fmt"\n\n  fmt.Println()\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
		at: 'strings.',
		title: /Add import/,
		expected:
			'  import "fmt"\n  import "strings"\n\n  fmt.Println()\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
	},
	extract: { title: /Extract constant/, expected: '  const newConst = 1 + 2\n  x := newConst\n' },
	organize: {
		block:
			'  import (\n    "fmt"\n    "strings"\n  )\n\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
		expected:
			'  import (\n    "strings"\n  )\n\n  return Server{Length: float64(strings.Count(props.Title, "a"))}',
	},
	error: { block: '  return Server{Length: "a"}', message: /cannot use "a"/, at: '"a"' },
	settings: {
		block: '  import "app/lib"\n\n  return Server{Length: lib.Extra}',
		settings: { gopls: { buildFlags: ['-tags=extra'] } },
		files: {
			'lib/lib.go': 'package lib\n',
			'lib/extra.go': '//go:build extra\n\npackage lib\n\nconst Extra = 1.0\n',
		},
	},
};

testServerBlocks(testCase);
testServerBlockSettings(testCase);
