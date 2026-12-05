import module from 'node:module';

// Most of a cold CLI run is V8 compiling TypeScript's compiler. Node can keep that bytecode on
// disk between runs (NODE_DISABLE_COMPILE_CACHE=1 turns it off). This module is the CLI's
// first import, so it runs before TypeScript, a CommonJS module compiled when it is evaluated.
module.enableCompileCache?.();
