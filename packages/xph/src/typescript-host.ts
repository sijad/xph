import { dirname, resolve } from 'node:path';
import { pathOptions } from './aliases.js';
import { isDependency } from './context.js';
import * as ts from './ts.js';

/** Compiler options of every template expression program. */
export const expressionOptions: ts.CompilerOptions = {
	strict: true,
	target: ts.ScriptTarget.ES2022,
	module: ts.ModuleKind.ESNext,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
	jsx: ts.JsxEmit.Preserve,
	noEmit: true,
	allowJs: true,
	allowImportingTsExtensions: true,
	skipLibCheck: true,
	types: [],
	lib: ['lib.es2022.d.ts'],
};

/**
 * The options for expressions of a component in `directory`: with the aliases of its project. In a
 * package, TypeScript only reads JavaScript, such as a helper of the component, up to a depth.
 */
export const expressionOptionsIn = (directory: string): ts.CompilerOptions => ({
	...expressionOptions,
	...pathOptions(directory),
	...(isDependency(directory) ? { maxNodeModuleJsDepth: 10 } : {}),
});

/**
 * One program, and so one type checker, for the template expressions of every component a
 * build compiles. Each virtual file is a module, so components only share what they import.
 * A component that reaches a file declaring globals gets its own program instead, because
 * those globals would otherwise be visible to every other component in the shared program.
 *
 * Files are added while components are prepared; the program is created on the first request,
 * and a file added after that compiles with its own program. So does a component whose nearest
 * tsconfig.json has other aliases than that of the first.
 */
export class SharedExpressionPrograms {
	private members = new Map<string, string>();
	private options?: ts.CompilerOptions;
	private created = false;
	private shared?: ts.Program;
	private reached = new Map<string, string[]>();

	add(name: string, code: string) {
		if (this.created) return;
		const options = expressionOptionsIn(dirname(name));
		this.options ??= options;
		if (JSON.stringify(options.paths) === JSON.stringify(this.options.paths))
			this.members.set(name, code);
	}

	/** The shared program containing a file, or undefined when it needs its own program. */
	program(name: string): ts.Program | undefined {
		if (!this.created) this.create();
		return this.shared && this.reached.has(name) ? this.shared : undefined;
	}

	/** Project files that a file reaches in the shared program. */
	files(name: string): string[] {
		return this.reached.get(name) ?? [];
	}

	dispose() {
		this.shared?.dispose();
		this.shared = undefined;
	}

	private create() {
		this.created = true;
		let members = this.members;
		while (members.size > 1) {
			const program = ts.createProgram(members, this.options!);
			const reached = this.reach(program);
			const isolated = new Set(
				[...members.keys()].filter((name) =>
					reached?.get(name)!.some((file) => ts.hasGlobalEffects(program.sourceFile(file)!)),
				),
			);
			if (reached && !isolated.size) {
				this.shared = program;
				for (const [name, files] of reached)
					this.reached.set(
						name,
						files.map((f) => resolve(f)),
					);
				return;
			}
			program.dispose();
			if (!reached) return;
			members = new Map([...members].filter(([name]) => !isolated.has(name)));
		}
	}

	/**
	 * The project files each member imports, directly or transitively. A project file that no
	 * walk reaches (an unusual reference) is attributed to every member; when such a file
	 * declares globals, the members cannot be told apart and nothing is shared.
	 */
	private reach(program: ts.Program) {
		const others = new Set(program.imported);
		// Most components only import files that others do too, so ask about all at once.
		const names = others.size ? program.fileNames.filter((name) => !ts.isLibrary(name)) : [];
		const known = new Map(program.importsOf(names).map((files, i) => [names[i], files]));
		const imports = new Map<string, string[]>();
		const importsOf = (name: string) => {
			let found = imports.get(name);
			if (found) return found;
			const file = program.sourceFile(name)!;
			found = [
				...known.get(name)!.values(),
				...file.referencedFiles.map(({ fileName }) =>
					ts.typescriptName(resolve(dirname(name), fileName)),
				),
			].filter((each) => each !== undefined && others.has(each)) as string[];
			imports.set(name, found);
			return found;
		};
		const reached = new Map<string, string[]>();
		const all = new Set<string>();
		for (const name of program.files.keys()) {
			const seen = new Set<string>();
			const queue = others.size ? [...importsOf(name)] : [];
			while (queue.length) {
				const next = queue.pop()!;
				if (seen.has(next)) continue;
				seen.add(next);
				all.add(next);
				queue.push(...importsOf(next));
			}
			reached.set(name, [...seen]);
		}
		const unreached = [...others].filter((name) => !all.has(name));
		if (unreached.some((name) => ts.hasGlobalEffects(program.sourceFile(name)!))) return undefined;
		for (const files of reached.values()) files.push(...unreached);
		return reached;
	}
}
