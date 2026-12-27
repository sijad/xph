import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

// Copies packages/xph-laravel, with its history, to the main branch of sijad/xph-laravel, since
// Packagist needs a composer.json at the root of a repository. Then releases the newest version in
// its CHANGELOG.md there, unless it has a tag already. Needs full history, not a shallow clone.
// With --dry-run, prints what it would push and release instead.
const root = resolve(import.meta.dirname, '..');
const prefix = 'packages/xph-laravel';
const repository = 'sijad/xph-laravel';
const url = `https://github.com/${repository}.git`;
const dryRun = process.argv.includes('--dry-run');
const run = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' });
const read = (...args) =>
	execFileSync('git', args, {
		cwd: root,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	}).trim();
const isAncestor = (ancestor, commit) => {
	const { status, stderr } = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, commit], {
		cwd: root,
		encoding: 'utf8',
	});
	if (status !== 0 && status !== 1) throw new Error(stderr);
	return status === 0;
};

const changelog = await readFile(join(root, prefix, 'CHANGELOG.md'), 'utf8');
const [, version, notes] =
	/^## (\d+\.\d+\.\d+)\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog) ?? [];
if (!version) throw new Error(`${prefix}/CHANGELOG.md has no "## x.y.z" heading.`);
if (!notes.trim()) throw new Error(`${prefix}/CHANGELOG.md has no notes for ${version}.`);

if (read('rev-parse', '--is-shallow-repository') === 'true')
	throw new Error('Splitting needs the full history: run git fetch --unshallow.');
const commit = read('subtree', 'split', `--prefix=${prefix}`);
read('fetch', '--no-tags', url, 'main');
const current = read('rev-parse', 'FETCH_HEAD');

if (commit === current) {
	console.log(`${repository} is up to date.`);
} else if (isAncestor(commit, current)) {
	// A rerun of an old job: releasing from here could tag an outdated commit.
	console.log(`${repository} has a newer version already, skipping.`);
	process.exit();
} else if (!isAncestor(current, commit)) {
	throw new Error(
		`${repository} has commits that ${prefix} lacks. Merge them with: git subtree merge --prefix=${prefix} ${current}`,
	);
} else {
	console.log(`Pushing to ${repository}${dryRun ? ' (dry run)' : ''}:`);
	console.log(read('log', '--oneline', `${current}..${commit}`));
	if (!dryRun) run('git', ['push', url, `${commit}:refs/heads/main`]);
}

const tag = `v${version}`;
if (read('ls-remote', url, `refs/tags/${tag}`)) {
	console.log(`${repository} ${tag} is already released, skipping.`);
} else {
	console.log(`Releasing ${repository} ${tag}${dryRun ? ' (dry run)' : ''}\n${notes.trim()}`);
	if (!dryRun)
		run('gh', [
			'release',
			'create',
			tag,
			'--repo',
			repository,
			'--target',
			commit,
			'--title',
			tag,
			'--notes',
			notes.trim(),
		]);
}
