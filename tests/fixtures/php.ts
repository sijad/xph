// The compiler with `target: 'php'` filled in, for tests of the PHP target and of behavior that
// does not depend on the target. xph itself has no default target.
import * as xph from '../../packages/xph/src/index.js';
import { LanguageServer as Server } from '../../packages/language-server/src/index.js';
import type { BuildOptions, CompileOptions, Config } from '../../packages/xph/src/index.js';

const php = <T extends { target?: Config['target'] }>(config?: T) => ({
	target: 'php' as const,
	...config,
});

export const compile = (source: string, options?: Partial<CompileOptions>) =>
	xph.compile(source, php(options));
export const build = (config?: Partial<Config>, options?: BuildOptions) =>
	xph.build(php(config), options);
export const createBuilder = (config?: Partial<Config>) => xph.createBuilder(php(config));
export const check = (config?: Partial<Config>) => xph.check(php(config));
export const extractServerScript = (source: string, language = xph.targetOf('php').serverBlock) =>
	xph.extractServerScript(source, language);

export class LanguageServer extends Server {
	constructor(send: (message: unknown) => void, config?: Partial<Config>) {
		super(send, php({ srcDir: 'src', ...config }));
	}
}
