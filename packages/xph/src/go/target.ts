import { basename } from 'node:path';
import type { TargetBackend } from '../target.js';
import { writeGo } from './build.js';
import { emitGo } from './emit.js';
import { GoExpressions } from './expressions.js';
import { GoLowering } from './lower.js';
import { goRunner } from './runner.js';
import { goServerBlock } from './server-block.js';

/**
 * Components as one Go package, by default `views`. Generated code is checked by the Go
 * compiler when the application builds, so this target has no check of its own.
 */
export const go: TargetBackend<GoExpressions, GoLowering> = {
	name: 'go',
	guide: {
		language: 'Go',
		serverBlock:
			'a `<script is:server>` block: the body of a Go function that receives `props *Props` and ends with `return Server{…}` (exported PascalCase fields; leading `import` lines are allowed)',
		docs: 'go',
	},
	serverBlock: goServerBlock,
	defaultOutDir: 'views',
	createExpressions: (...args) => new GoExpressions(...args),
	createLowering: (...args) => new GoLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		const id = ctx.options.scopeId ?? basename(ctx.filename).replace(/\.xph$/, '');
		const code = emitGo(ctx, ir, lowering, expressions, block, id);
		ctx.result.go = { code, types: [...expressions.types.defs.values()] };
	},
	output: (result) => result.go?.code ?? '',
	runner: goRunner,
	write: writeGo,
};
