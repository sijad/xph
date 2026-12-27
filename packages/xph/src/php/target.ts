import type { TargetBackend } from '../target.js';
import { writePHP } from './build.js';
import { analyzePHP, analyzePHPBatch, phpMissing } from './check.js';
import { emitPHP } from './emit.js';
import { PhpExpressions } from './expressions.js';
import { PhpLowering } from './lower.js';
import { phpRunner } from './runner.js';
import { phpServerBlock } from './server-block.js';

/** Components as PHP closures, loaded through `dist/xph.php`. */
export const php: TargetBackend<PhpExpressions, PhpLowering> = {
	name: 'php',
	guide: {
		language: 'PHP',
		serverBlock:
			'a `<script is:server>` block: PHP (no `<?php` tag) that reads `$props` and returns an array matching `Server`',
		docs: 'php',
	},
	serverBlock: phpServerBlock,
	serverFile: {
		extensions: ['.php'],
		read: (code) => ({ start: /^\uFEFF?\s*<\?php(?=\s|$)/i.exec(code)?.[0].length ?? 0 }),
	},
	defaultOutDir: 'dist',
	createExpressions: (...args) => new PhpExpressions(...args),
	createLowering: (...args) => new PhpLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		ctx.result.php = ctx.result.renderless
			? "<?php\nreturn static fn (): string => '';\n"
			: emitPHP(ctx, ir, lowering.markupHelpers, expressions, block);
	},
	output: (result) => result.php ?? '',
	check: {
		one: analyzePHP,
		all: analyzePHPBatch,
		unavailable: phpMissing,
	},
	runner: phpRunner,
	write: writePHP,
};
