import { existsSync } from 'node:fs';
import { copyFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { exec } from '../process.js';
import type { TargetRunner } from '../target.js';
import { RUNTIME } from './emit.js';
import { moduleName } from './types.js';

const main = (views: string, component: string) => `package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"

	views ${JSON.stringify(views)}

	xph ${JSON.stringify(RUNTIME)}
)

func render[P any](component xph.Component[P]) error {
	var input struct {
		Props json.RawMessage
		Slots map[string]string
	}
	if err := json.NewDecoder(os.Stdin).Decode(&input); err != nil {
		return err
	}
	var props P
	if err := json.Unmarshal(input.Props, &props); err != nil {
		return err
	}
	slots := xph.Slots{}
	for name, markup := range input.Slots {
		markup := markup
		slots[name] = func(out *xph.Out, _ []xph.Data) { out.Raw(markup) }
	}
	into := component.RenderInto
	component.RenderInto = func(out *xph.Out, props *P, _ xph.Slots) { into(out, props, slots) }
	html, err := component.Render(props)
	if err != nil {
		return err
	}
	fmt.Print(string(html))
	return nil
}

func main() {
	if err := render(views.${component}); err != nil {
		var failure *xph.Error
		if errors.As(err, &failure) {
			fmt.Fprintln(os.Stderr, failure.Details())
		} else {
			fmt.Fprintln(os.Stderr, err)
		}
		os.Exit(1)
	}
}
`;

/** A temporary `main` package inside the module, so the module's own packages resolve. */
export const goRunner: TargetRunner = {
	directory(projectOutDir) {
		let directory = dirname(projectOutDir);
		while (!existsSync(directory)) directory = dirname(directory);
		return directory;
	},
	async run({ id, props, slots, directory, outDir, projectOutDir, signal }) {
		try {
			// Other Go files in outDir belong to the package and may define what server blocks use.
			for (const name of await readdir(projectOutDir).catch(() => [] as string[]))
				if (name.endsWith('.go') && !name.endsWith('.xph.go') && !name.endsWith('_test.go'))
					await copyFile(join(projectOutDir, name), join(outDir, name));
			const listed = await exec('go', ['list', '-f', '{{.ImportPath}}', '.'], {
				cwd: outDir,
				signal,
			});
			if (listed.code) return { error: listed.stderr.trim() };
			// Linking renames components whose names clash, so read the name it chose.
			const code = await readFile(join(outDir, moduleName(id) + '.xph.go'), 'utf8');
			const component = /^var (\w+) = xph\.Component\[/m.exec(code)?.[1];
			if (!component) return { error: `No component in the Go code of ${id}.` };
			await writeFile(join(directory, 'main.go'), main(listed.stdout.trim(), component));
			const run = await exec('go', ['run', '.'], {
				cwd: directory,
				signal,
				input: JSON.stringify({ props, slots }),
			});
			return run.code
				? { error: run.stderr.replace(/\n?exit status 1\s*$/, '').trim() }
				: { html: run.stdout };
		} catch (e) {
			return { error: `Cannot run go. ${(e as Error).message}` };
		}
	},
};
