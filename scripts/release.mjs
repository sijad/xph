import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

// Publishes every package whose package.json version is not on npm yet, then tags and releases it.
// Order matters: xph-wordpress, xph-cloudflare, xph-laravel and prettier-plugin-xph peer on xph.
// The Rust runtime (packages/xph-rust) is published to crates.io the same way, when its
// Cargo.toml version is not there yet, and tagged `xph-rust@X.Y.Z`, since `xph@` is npm's.
// The Go runtime (packages/xph-go) has no registry: Go fetches it from this repository, so a
// version is a `packages/xph-go/vX.Y.Z` tag, made for the version in its VERSION file. Go's proxy
// keeps a version forever, so an existing tag is never moved.
// The VS Code extension (packages/vscode) goes to the Visual Studio Marketplace, when its version
// is not there yet, and is tagged `xph-vscode@X.Y.Z`. It comes last, so that a Marketplace failure
// holds back nothing else. Its trusted publishing policy names this repository and ci.yml.
const root = resolve(import.meta.dirname, '..');
const packages = ['xph', 'xph-wordpress', 'xph-cloudflare', 'xph-laravel', 'prettier-plugin-xph'];
const dryRun = process.argv.includes('--dry-run');
const run = (command, args, options = {}) =>
	execFileSync(command, args, { cwd: root, stdio: 'inherit', ...options });
const published = (name, version) => {
	try {
		execFileSync('npm', ['view', `${name}@${version}`, 'version'], { stdio: 'pipe' });
		return true;
	} catch (error) {
		if (String(error.stderr).includes('E404')) return false;
		throw error;
	}
};

// crates.io asks API clients to name themselves in the User-Agent.
const crateVersionPublished = async (name, version) => {
	const response = await fetch(`https://crates.io/api/v1/crates/${name}/${version}`, {
		headers: { 'User-Agent': 'xph-release (https://github.com/sijad/xph)' },
	});
	if (response.status === 404) return false;
	if (!response.ok) throw new Error(`crates.io answered ${response.status} for ${name}@${version}`);
	return true;
};
const release = (tag, options = []) =>
	run('gh', [
		'release',
		'create',
		tag,
		'--target',
		process.env.GITHUB_SHA ?? 'main',
		'--title',
		tag,
		'--generate-notes',
		...options,
	]);

const dir = await mkdtemp(join(tmpdir(), 'xph-release-'));
try {
	for (const name of packages) {
		const pkg = JSON.parse(await readFile(join(root, 'packages', name, 'package.json'), 'utf8'));
		const tag = `${name}@${pkg.version}`;
		if (published(name, pkg.version)) {
			console.log(`${tag} is already published, skipping.`);
			continue;
		}
		console.log(`Releasing ${tag}${dryRun ? ' (dry run)' : ''}`);
		// pnpm pack rewrites workspace: ranges; npm publish handles provenance and trusted publishing.
		run('pnpm', ['--filter', name, 'pack', '--pack-destination', dir]);
		const tarball = join(dir, `${name}-${pkg.version}.tgz`);
		const distTag = pkg.version.includes('-') ? 'next' : 'latest';
		run('npm', [
			'publish',
			tarball,
			'--access',
			'public',
			'--tag',
			distTag,
			...(dryRun ? ['--dry-run'] : ['--provenance']),
		]);
		if (dryRun) continue;
		release(tag, distTag === 'next' ? ['--prerelease'] : []);
	}

	const crate = join(root, 'packages', 'xph-rust');
	const manifest = await readFile(join(crate, 'Cargo.toml'), 'utf8');
	const crateName = manifest.match(/^name = "([^"]+)"/m)[1];
	const crateVersion = manifest.match(/^version = "([^"]+)"/m)[1];
	const crateTag = `xph-rust@${crateVersion}`;
	if (await crateVersionPublished(crateName, crateVersion)) {
		console.log(`${crateTag} is already published, skipping.`);
	} else {
		console.log(`Releasing ${crateTag}${dryRun ? ' (dry run)' : ''}`);
		// cargo reads the token from CARGO_REGISTRY_TOKEN, which trusted publishing provides.
		run('cargo', ['publish', ...(dryRun ? ['--dry-run'] : [])], { cwd: crate });
		// npm's xph stays the repository's latest release.
		if (!dryRun)
			release(crateTag, [
				...(crateVersion.includes('-') ? ['--prerelease'] : []),
				'--latest=false',
			]);
	}

	const version = (await readFile(join(root, 'packages', 'xph-go', 'VERSION'), 'utf8')).trim();
	if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version))
		throw new Error(`packages/xph-go/VERSION is not a version: ${version}`);
	const goTag = `packages/xph-go/v${version}`;
	// Ask GitHub: CI's shallow checkout has no tags.
	const tagged = execFileSync('git', ['ls-remote', '--tags', 'origin', `refs/tags/${goTag}`], {
		cwd: root,
		encoding: 'utf8',
	}).trim();
	if (tagged) {
		console.log(`${goTag} is already tagged, skipping.`);
	} else {
		console.log(`Releasing ${goTag}${dryRun ? ' (dry run)' : ''}`);
		if (!dryRun)
			release(goTag, [...(version.includes('-') ? ['--prerelease'] : []), '--latest=false']);
	}

	const extension = JSON.parse(
		await readFile(join(root, 'packages', 'vscode', 'package.json'), 'utf8'),
	);
	const extensionTag = `${extension.name}@${extension.version}`;
	const listing = JSON.parse(
		execFileSync(
			'pnpm',
			['exec', 'vsce', 'show', `${extension.publisher}.${extension.name}`, '--json'],
			{ cwd: root, encoding: 'utf8' },
		),
	);
	if (!Array.isArray(listing?.versions))
		throw new Error(`The Marketplace did not list the versions of ${extension.name}.`);
	if (listing.versions.some(({ version }) => version === extension.version)) {
		console.log(`${extensionTag} is already published, skipping.`);
	} else {
		console.log(`Releasing ${extensionTag}${dryRun ? ' (dry run)' : ''}`);
		run('node', ['scripts/package-vsix.mjs']);
		const vsix = join(root, 'packages', 'vscode', `${extension.name}-${extension.version}.vsix`);
		if (!dryRun) {
			run('pnpm', ['exec', 'vsce', 'publish', '--oidc', '--packagePath', vsix]);
			release(extensionTag, ['--latest=false']);
		}
	}
} finally {
	await rm(dir, { recursive: true, force: true });
}
