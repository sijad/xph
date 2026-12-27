import type { TargetBackend } from '../target.js';
import { writeJS } from './build.js';
import { checkServerBlocks } from './check.js';
import { emitModule } from './emit.js';
import { JsExpressions } from './expressions.js';
import { JsLowering } from './lower.js';
import { jsRunner } from './runner.js';
import { jsServerBlock } from './server-block.js';

/** Components as JavaScript modules with type declarations, by default in `views`. */
export const js: TargetBackend<JsExpressions, JsLowering> = {
	name: 'js',
	guide: {
		language: 'JavaScript',
		serverBlock:
			'a `<script is:server>` block: the body of an async TypeScript function that receives `props: Props` and returns `Server` (top-level `import` and `await` are allowed)',
		docs: 'js',
	},
	serverBlock: jsServerBlock,
	serverFile: { extensions: ['.js', '.ts'] },
	sharesScripts: true,
	defaultOutDir: 'views',
	createExpressions: (...args) => new JsExpressions(...args),
	createLowering: (...args) => new JsLowering(...args),
	emit(ctx, ir, lowering, expressions, block) {
		ctx.result.js = emitModule(ctx, ir, lowering, expressions, block);
	},
	output: ({ js }) => (js ? (js.server?.code ?? '') + js.render : ''),
	check: {
		one: async (result) => checkServerBlocks([result])[0],
		all: async (results, _config, inputs, run) => checkServerBlocks(results, inputs, run),
		readsProject: true,
	},
	runner: jsRunner,
	write: writeJS,
};
