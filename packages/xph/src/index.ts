export { compile } from './compiler.js';
export { frontmatterConstants } from './literal.js';
export { linkRust, type RustComponent, type RustLinkOptions } from './rust/link.js';
export { linkGo, type GoComponent, type GoLinkOptions } from './go/link.js';
export { build, createBuilder, stylesOnly, updateOf } from './build.js';
export { cssClasses, resolveCSS } from './bundle.js';
export { islandPath } from './islands.js';
export { withoutAlias } from './aliases.js';
export { hash } from './context.js';
export { packManifest, phpManifest, resolveAssets } from './output.js';
export { configPath, configReloader } from './cli-config.js';
export { assetBaseOf, idFromPath, importPath, pathFrom, projectPaths } from './paths.js';
export { clientTypes } from './typescript.js';
export { bindingOf, componentImports, isShared, type ComponentBinding } from './components.js';
export type { BuildOptions, BuildResult } from './build.js';
export { check, analyzePHP, type CheckOptions } from './check.js';
export { configFiles, findConfig, loadConfig } from './config.js';
export {
	position,
	offsetAt,
	diagnosticLocation,
	byteOffset,
	extractServerScript,
	findFrontmatter,
	maskAttributes,
} from './source.js';
export { fullSource, located, serverBlockOf } from './server-file.js';
export { forgetPackages, resolveModule } from './packages.js';
export { isServerFile, targetOf } from './targets.js';
export { explain, diagnosticCodes } from './explain.js';
export {
	formatDiagnostic,
	formatDiagnostics,
	formatInProject,
	reportInProject,
	diagnosticRecords,
	jsonReport,
	type DiagnosticRecord,
} from './report.js';
export { inspectComponents, formatComponents, type ComponentInfo } from './inspect.js';
export { readDocs, docTopics } from './docs.js';
export { renderComponent, type RenderOptions, type RenderResult } from './render.js';
export {
	init,
	scaffold,
	agentsGuide,
	updateAgents,
	xphVersion,
	packageVersion,
	type ScaffoldOptions,
	type ScaffoldResult,
	type AgentsGuideOptions,
	type InitOptions,
	type InitResult,
	type FileEdit,
} from './init.js';
export {
	loadTemplate,
	templateNames,
	type Template,
	type TemplateManifest,
	type TemplateStep,
} from './templates.js';
export { outDirOf } from './build.js';
export { fieldIdent as rustFieldName, moduleName as rustModuleName } from './rust/types.js';
export { SERVER_BLOCK_END, SERVER_BLOCK_START } from './rust/emit.js';
export { exported as goFieldName, moduleName as goModuleName } from './go/types.js';
export { packageName as goPackageName } from './go/build.js';
export {
	RUNTIME as GO_RUNTIME,
	SERVER_BLOCK_END as GO_SERVER_BLOCK_END,
	SERVER_BLOCK_START as GO_SERVER_BLOCK_START,
	isRuntimeImport as isGoRuntimeImport,
	splitImports as splitGoImports,
} from './go/emit.js';
/** The TypeScript that xph runs, for its language server. */
export * as ts from './ts-api.js';
export { serverModuleOf, serverOptions, type ServerModule } from './js/check.js';
export type { ServerBlockLanguage, TargetBackend, Manifest } from './target.js';
export type * from './types.js';
