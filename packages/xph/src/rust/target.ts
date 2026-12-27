import { basename } from 'node:path';
import { mapServerBlock } from '../syntax.js';
import type { TargetBackend } from '../target.js';
import { writeRust } from './build.js';
import { rustCheck } from './check.js';
import { emitRust, SERVER_BLOCK_START } from './emit.js';
import { RustExpressions } from './expressions.js';
import { RustLowering } from './lower.js';
import { rustRunner } from './runner.js';
import { rustServerBlock } from './server-block.js';

/**
 * Components as a Rust module, by default `src/views`. Generated code is compiled with
 * the application, so xph only checks the syntax of server blocks.
 */
export const rust: TargetBackend<RustExpressions, RustLowering> = {
	name: 'rust',
	guide: {
		language: 'Rust',
		serverBlock:
			'a `<script is:server>` block: the body of an async Rust function that receives `props: &Props` and ends in `Server { … }` (snake_case fields); `?` works on any error, and an early `return` gives a `Result`: `return Ok(Server { … })` or `return Err(…)`',
		docs: 'rust',
		output: "cargo's `OUT_DIR` (written by `build.rs`)",
	},
	serverBlock: rustServerBlock,
	serverFile: { extensions: ['.rs'] },
	defaultOutDir: 'src/views',
	createExpressions: (...args) => new RustExpressions(...args),
	createLowering: (...args) => new RustLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		const id = ctx.options.scopeId ?? basename(ctx.filename).replace(/\.xph$/, '');
		const code = emitRust(ctx, ir, lowering, expressions, block, id);
		mapServerBlock(ctx.result, code, block, SERVER_BLOCK_START);
		ctx.result.rust = { code, types: [...expressions.types.defs.values()] };
	},
	output: (result) => result.rust?.code ?? '',
	check: rustCheck,
	runner: rustRunner,
	write: writeRust,
};
