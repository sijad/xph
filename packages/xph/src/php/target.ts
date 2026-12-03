import { Expressions } from '../expressions.js';
import { Lowering } from '../lower.js';
import type { TargetBackend } from '../target.js';
import { writePHP } from './build.js';
import { analyzePHP, analyzePHPBatch } from './check.js';
import { emitPHP } from './emit.js';
import { phpServerBlock } from './server-block.js';

/** Components as PHP closures, loaded through `dist/xph.php`. */
export const php: TargetBackend = {
	name: 'php',
	serverBlock: phpServerBlock,
	defaultOutDir: 'dist',
	createExpressions: (...args) => new Expressions(...args),
	createLowering: (...args) => new Lowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		ctx.result.php = ctx.result.renderless
			? "<?php\nreturn static fn (): string => '';\n"
			: emitPHP(ctx, ir, lowering.markupHelpers, expressions, block);
	},
	output: (result) => result.php,
	check: {
		one: analyzePHP,
		all: analyzePHPBatch,
		skipped: (options) =>
			options.skipPhpCheck
				? {
						source: 'php',
						severity: 'warning',
						start: 0,
						end: 0,
						message: 'PHP syntax validation skipped (--skip-php-check).',
					}
				: undefined,
	},
	write: writePHP,
};
