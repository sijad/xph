import { expect, it } from 'vitest';
import { Connection } from '../packages/language-server/src/connection.js';

/** A server that answers `count` with how often it was asked, after `fail` errors with `code`. */
const server = (fail: number, code: number) => `
	let asked = 0;
	let buffer = '';
	process.stdin.on('data', (chunk) => {
		buffer += chunk;
		for (let match; (match = /^Content-Length: (\\d+)\\r\\n\\r\\n/.exec(buffer)); ) {
			const end = match[0].length + Number(match[1]);
			if (buffer.length < end) return;
			const { id } = JSON.parse(buffer.slice(match[0].length, end));
			buffer = buffer.slice(end);
			const answer = ++asked > ${fail} ? { result: asked } : { error: { code: ${code}, message: '' } };
			const body = JSON.stringify({ jsonrpc: '2.0', id, ...answer });
			process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n' + body);
		}
	});
`;

const ask = async (fail: number, code: number, timeout?: number) => {
	const connection = new Connection({
		label: 'Test',
		command: process.execPath,
		args: ['-e', server(fail, code)],
		log: () => {},
		setting: () => null,
	});
	try {
		return await connection.request('count', {}, timeout);
	} finally {
		connection.dispose();
	}
};

it('asks again when the state of the server changed under a request', async () => {
	expect(await ask(2, -32801)).toBe(3);
	// Other errors are final.
	expect(await ask(2, -32603)).toBeNull();
	// The time limit covers every attempt.
	expect(await ask(Infinity, -32801, 500)).toBeNull();
});
