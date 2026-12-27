import type { TargetBackend } from '../target.js';
import { emitRender } from '../js/emit.js';
import { JsLowering } from '../js/lower.js';
import { PreviewExpressions } from './expressions.js';

/**
 * Compiles a project of any target to JavaScript, for `xph render`. Server blocks are still
 * scanned as the target's language, but their code is not used.
 */
export const previewBackend = (
	target: TargetBackend,
): TargetBackend<PreviewExpressions, JsLowering> => ({
	name: target.name,
	guide: target.guide,
	serverBlock: target.serverBlock,
	serverFile: target.serverFile,
	defaultOutDir: target.defaultOutDir,
	runner: target.runner,
	createExpressions: (...args) => new PreviewExpressions(...args),
	createLowering: (...args) => new JsLowering(...args),
	emit(ctx, ir, lowering, expressions) {
		ctx.result.preview = emitRender(
			ctx,
			ir,
			lowering.markupHelpers,
			expressions,
			ctx.options.scopeId!,
			{ position: (offset) => offset },
		);
	},
	output: (result) => result.preview ?? '',
	write: () => Promise.reject(new Error('A preview is not written.')),
});
