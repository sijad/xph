import type { TargetBackend } from '../target.js';
import { emitJS } from './emit.js';
import { JsExpressions } from './expressions.js';
import { JsLowering } from './lower.js';

/**
 * Compiles a project of any target to JavaScript, for `xph render`. Server blocks are still
 * scanned as the target's language, but their code is not used.
 */
export const previewBackend = (
	target: TargetBackend,
): TargetBackend<JsExpressions, JsLowering> => ({
	name: target.name,
	guide: target.guide,
	serverBlock: target.serverBlock,
	defaultOutDir: target.defaultOutDir,
	runner: target.runner,
	createExpressions: (...args) => new JsExpressions(...args),
	createLowering: (...args) => new JsLowering(...args),
	emit(ctx, ir, lowering) {
		ctx.result.preview = emitJS(ctx, ir, lowering.markupHelpers, ctx.options.scopeId!);
	},
	output: (result) => result.preview ?? '',
	write: () => Promise.reject(new Error('A preview is not written.')),
});
