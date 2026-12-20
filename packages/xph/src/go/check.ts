import { byteOffset } from '../source.js';
import { formatterCheck } from '../syntax.js';

/** gofmt parses a file without its module; the Go compiler checks types when the application builds. */
export const goCheck = formatterCheck({
	source: 'go',
	tool: 'gofmt',
	// Without its line directives, gofmt reports positions in this code.
	code: (result) => (result.go?.code ?? '').replace(/^\/\/line /gm, '//     '),
	async parse(_code, run) {
		const { stderr } = await run(['-e']);
		const error = /^<standard input>:(\d+):(\d+): (.+)$/m.exec(stderr);
		return (
			(error && {
				message: error[3],
				line: Number(error[1]) - 1,
				column: (line) => byteOffset(line, Number(error[2]) - 1),
			}) ||
			undefined
		);
	},
});
