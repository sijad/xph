import { formatterCheck, type SyntaxFailure } from '../syntax.js';

/** The edition is the crate's choice and changes the syntax, so code may parse in either. */
const editions = ['2024', '2021'];

/** rustfmt parses a module without its crate; rustc checks types when the application builds. */
export const rustCheck = formatterCheck({
	source: 'rust',
	tool: 'rustfmt',
	// rustup installs a launcher even when the toolchain has no rustfmt.
	probe: ['--version'],
	code: (result) => result.rust?.code ?? '',
	async parse(_code, run) {
		let first: SyntaxFailure | undefined;
		for (const edition of editions) {
			const { stderr } = await run(['--edition', edition, '--emit', 'stdout', '--color', 'never']);
			const error = /^error(?:\[E\d+\])?: (.+)\n\s*--> <stdin>:(\d+):(\d+)/m.exec(stderr);
			if (!error) return undefined;
			const column = Number(error[3]) - 1;
			first ??= {
				message: error[1],
				line: Number(error[2]) - 1,
				column: (line) => [...line].slice(0, column).join('').length,
			};
		}
		return first;
	},
});
