import { basename } from 'node:path';
import { mapServerBlock } from '../syntax.js';
import type { TargetBackend } from '../target.js';
import { writeGo } from './build.js';
import { goCheck } from './check.js';
import { emitGo } from './emit.js';
import { GoExpressions } from './expressions.js';
import { GoLowering } from './lower.js';
import { goRunner } from './runner.js';
import { goServerBlock } from './server-block.js';

/**
 * Components as one Go package, by default `views`. Generated code is compiled with
 * the application, so xph only checks the syntax of server blocks.
 */
export const go: TargetBackend<GoExpressions, GoLowering> = {
	name: 'go',
	guide: {
		language: 'Go',
		serverBlock:
			'a `<script is:server>` block: the body of a Go function that receives `ctx context.Context` and `props *Props`, and ends with `return Server{…}` (exported PascalCase fields; leading `import` lines are allowed)',
		docs: 'go',
	},
	serverBlock: goServerBlock,
	serverFile: {
		extensions: ['.go'],
		read(code) {
			const ignore = /^\uFEFF?\s*\/\/go:build ignore[^\S\n]*(?:\n|$)/.exec(code);
			return ignore
				? { start: ignore[0].length }
				: {
						start: 0,
						problem: 'must start with `//go:build ignore`, as it is no Go file of its own.',
					};
		},
	},
	defaultOutDir: 'views',
	createExpressions: (...args) => new GoExpressions(...args),
	createLowering: (...args) => new GoLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		const id = ctx.options.scopeId ?? basename(ctx.filename).replace(/\.xph$/, '');
		const code = emitGo(ctx, ir, lowering, expressions, block, id);
		mapServerBlock(ctx.result, code, block, '//line ');
		ctx.result.go = { code, types: [...expressions.types.defs.values()] };
	},
	output: (result) => result.go?.code ?? '',
	check: goCheck,
	runner: goRunner,
	write: writeGo,
};
