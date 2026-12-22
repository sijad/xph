import { existsSync } from 'node:fs';
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { exec } from '../process.js';
import type { RunInput, TargetRunner } from '../target.js';
import { dataLiteral } from './data.js';
import { componentStruct, moduleName, rustString } from './types.js';

function main({ outDir, id, props, slots }: RunInput) {
	const path = `views::${moduleName(id)}`;
	const entries = Object.entries(slots);
	const names = entries.map(([name]) => rustString(name)).join(', ');
	const arms = entries
		.map(([name, html]) => `${rustString(name)} => ${rustString(html)}, `)
		.join('');
	return `// Written by \`xph render\` and removed when it ends.
#![allow(warnings)]

#[path = ${rustString(join(outDir, 'mod.rs'))}]
mod views;

async fn render() -> xph::Result<String> {
    let props = <${path}::Props as xph::FromData>::from_data(${dataLiteral(props)})?;
    let slots = xph::slots(&[${names}], |name: xph::SlotName, _: Vec<xph::Data>, mut out: xph::Out| async move {
        out.raw(match name.0 { ${arms}_ => "" });
        Ok(out)
    });
    let mut out = xph::Out::new();
    <${path}::${componentStruct(id)} as xph::Component>::render_into(&props, &slots, &mut out).await?;
    Ok(out.into_html().into_string())
}

fn main() {
    match xph::block_on(render()) {
        Ok(html) => print!("{html}"),
        Err(error) => {
            eprintln!("{}", error.details());
            std::process::exit(1);
        }
    }
}
`;
}

/** The crate that holds the project: the nearest directory with a Cargo.toml. */
function crateOf(directory: string): string | undefined {
	for (let dir = directory; ; dir = dirname(dir)) {
		if (existsSync(join(dir, 'Cargo.toml'))) return dir;
		if (dirname(dir) === dir) return undefined;
	}
}

/** A temporary example of the crate, so server blocks can use the crate's dependencies. */
export const rustRunner: TargetRunner = {
	directory: () => tmpdir(),
	async run(input) {
		const crate = crateOf(input.root);
		if (!crate) return { error: `No Cargo.toml found in ${input.root} or its parent directories.` };
		const examples = join(crate, 'examples');
		const existed = existsSync(examples);
		const name = 'xph_render_' + basename(input.directory).replace(/^.*-/, '');
		const file = join(examples, name + '.rs');
		try {
			await mkdir(examples, { recursive: true });
			await writeFile(file, main(input));
			const { code, stdout, stderr } = await exec('cargo', ['run', '--quiet', '--example', name], {
				cwd: crate,
				signal: input.signal,
				env: { ...process.env, CARGO_TERM_COLOR: 'never' },
			});
			return code ? { error: stderr.trim() } : { html: stdout };
		} catch (e) {
			return { error: `Cannot run cargo. ${(e as Error).message}` };
		} finally {
			await rm(file, { force: true });
			// Fails, as it should, when something else was added to it.
			if (!existed) await rmdir(examples).catch(() => {});
		}
	},
};
