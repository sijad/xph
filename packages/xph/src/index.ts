export { compile } from './compiler.js';
export { frontmatterConstants } from './literal.js';
export { linkRust, type RustComponent, type RustLinkOptions } from './rust/link.js';
export { build, createBuilder, stylesOnly } from './build.js';
export { componentImports, type ComponentBinding } from './components.js';
export type { BuildOptions, BuildResult } from './build.js';
export { check, analyzePHP } from './check.js';
export { configFiles, findConfig, loadConfig } from './config.js';
export {
	position,
	offsetAt,
	diagnosticLocation,
	byteOffset,
	extractServerScript,
} from './source.js';
export { targetOf } from './targets.js';
export { explain, diagnosticCodes } from './explain.js';
export {
	formatDiagnostic,
	diagnosticRecords,
	jsonReport,
	type DiagnosticRecord,
} from './report.js';
export { inspectComponents, formatComponents, type ComponentInfo } from './inspect.js';
export { readDocs, docTopics } from './docs.js';
export {
	init,
	scaffold,
	agentsGuide,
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
export { moduleName as rustModuleName } from './rust/types.js';
export { SERVER_BLOCK_END, SERVER_BLOCK_START } from './rust/emit.js';
export type { ServerBlockLanguage, TargetBackend, Manifest } from './target.js';
export type * from './types.js';
