import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../process.js';
import type { TargetRunner } from '../target.js';
import { phpExecutable } from './check.js';

/** Props and slots arrive on stdin. Composer's autoloader makes the project's classes available. */
const SCRIPT = `
[$directory, $autoload] = [$argv[1], $argv[2] ?? ''];
if ($autoload !== '') require $autoload;
require $directory . '/xph.php';
\\Xph\\enableRuntimeDiagnostics();
$input = json_decode(stream_get_contents(STDIN), true, 512, JSON_THROW_ON_ERROR);
foreach ($input['restored'] as $found) {
  // Maps are arrays, as decoded.
  if ($found['kind'] !== 'date') continue;
  $place = &$input['props'];
  foreach ($found['path'] as $key) $place = &$place[$key];
  $seconds = (int) floor($found['millis'] / 1000);
  $place = (new \\DateTimeImmutable('@' . $seconds))->modify('+' . ($found['millis'] - $seconds * 1000) . ' milliseconds');
  unset($place);
}
$slots = array_map(static fn (string $html) => static fn (): string => $html, $input['slots']);
try {
  echo \\Xph\\render($input['id'], $input['props'], $slots ?: null);
} catch (\\Throwable $error) {
  fwrite(STDERR, \\Xph\\formatRuntimeError($error));
  exit(1);
}
`;

export const phpRunner: TargetRunner = {
	directory: () => tmpdir(),
	async run({ config, root, id, props, restored, slots, outDir, signal }) {
		const autoload = join(root, 'vendor', 'autoload.php');
		const executable = phpExecutable(config);
		// Warnings would otherwise end up inside the HTML.
		const settings = ['display_errors=stderr', 'log_errors=0', 'html_errors=0'];
		const args = settings.flatMap((setting) => ['-d', setting]);
		args.push('-r', SCRIPT, '--', outDir);
		if (existsSync(autoload)) args.push(autoload);
		try {
			const { code, stdout, stderr } = await exec(executable, args, {
				cwd: root,
				signal,
				input: JSON.stringify({ id, props, restored, slots }),
			});
			return code
				? { error: stderr.trim() || stdout.trim() || `PHP exited with code ${code}.` }
				: { html: stdout };
		} catch (e) {
			return { error: `Cannot run php (${executable}). ${(e as Error).message}` };
		}
	},
};
