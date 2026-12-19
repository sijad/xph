import { basename } from 'node:path';
import type { TargetBackend } from '../target.js';
import { writeRust } from './build.js';
import { emitRust } from './emit.js';
import { RustExpressions } from './expressions.js';
import { RustLowering } from './lower.js';
import { rustRunner } from './runner.js';
import { rustServerBlock } from './server-block.js';

/**
 * Components as a Rust module, by default `src/views`. Generated code is checked by rustc
 * when the application builds, so this target has no check of its own.
 */
export const rust: TargetBackend<RustExpressions, RustLowering> = {
	name: 'rust',
	guide: {
		language: 'Rust',
		serverBlock:
			'a `<script is:server>` block: the body of a Rust function that receives `props: &Props` and returns `Server { … }` (snake_case fields)',
		docs: 'rust',
		output: "cargo's `OUT_DIR` (written by `build.rs`)",
	},
	serverBlock: rustServerBlock,
	defaultOutDir: 'src/views',
	createExpressions: (...args) => new RustExpressions(...args),
	createLowering: (...args) => new RustLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		const id = ctx.options.scopeId ?? basename(ctx.filename).replace(/\.xph$/, '');
		const code = emitRust(ctx, ir, lowering, expressions, block, id);
		ctx.result.rust = { code, types: [...expressions.types.defs.values()] };
	},
	output: (result) => result.rust?.code ?? '',
	runner: rustRunner,
	write: writeRust,
};
