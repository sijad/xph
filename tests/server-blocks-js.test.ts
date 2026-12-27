import { testServerBlocks, type ServerBlockCase } from './fixtures/server-blocks.js';

const testCase: ServerBlockCase = {
	target: 'js',
	available: true,
	config: {},
	files: {
		'lib/shout.ts':
			'/** Shouts. */\nexport function shout(t: string) { return t; }\nexport const other = 1;\n',
	},
	valid: '  return { length: 1 };',
	completion: {
		block: '  const x = shou|;\n  return { length: x.length };',
		label: /^shout$/,
		expected:
			"  import { shout } from '../../lib/shout.ts';\n\n  const x = shout;\n  return { length: x.length };",
	},
	missing: {
		block:
			"  import { other } from '../../lib/shout.ts';\n\n  return { length: other + shout('a').length };",
		at: 'shout(',
		title: /import/,
		expected:
			"  import { other, shout } from '../../lib/shout.ts';\n\n  return { length: other + shout('a').length };",
	},
	organize: {
		block:
			"  import { shout, other } from '../../lib/shout.ts';\n\n  return { length: shout('a').length };",
		expected:
			"  import { shout } from '../../lib/shout.ts';\n\n  return { length: shout('a').length };",
	},
	error: { block: "  return { length: 'a' };", message: /not assignable/, at: 'length:' },
};

testServerBlocks(testCase);
