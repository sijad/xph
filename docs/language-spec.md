# xph language specification

Status: draft for the Rust compiler (phase 1). This defines what a `.xph` component may contain
and how it is typed without the TypeScript checker. It is the contract for `xph-compiler`. The
TypeScript compiler in `packages/xph` remains the reference behavior until the Rust compiler
matches it on every fixture.

## 1. Architecture

```
.xph ──oxc parse──► frontmatter ──literal reader──► constants (literal tier: no Node)
                                └─Node runner─────► constants + call results (runtime tier, §2.3)
                    template    ──────────────────► template AST
                    contracts   ──resolver────────► types (§3; type providers run in Node)
template AST + types + values ──checker (§4–§6)──► IR ──► Rust | PHP emitter
```

- **Parsing**: frontmatter, types and expressions are parsed as TypeScript/TSX by `oxc_parser`.
  Editors keep TS syntax, and the language server keeps working on the same files.
- **Types** are read syntactically (§3). No type inference over arbitrary TypeScript, and no
  type-level computation.
- **Frontmatter has two tiers**, decided from its syntax alone (§2.1). Literal-tier frontmatter
  is read, never run, so it compiles with no JavaScript runtime. Runtime-tier frontmatter, and
  type providers (§3.5), run in **Node**, started only when a component needs it (§2.3). A Rust
  project whose components are all literal tier builds without Node.
- **Request-time expressions** are a small language (§4) with its own checker, narrowing (§5)
  and assignability (§6). This replaces every `checker.*` call in `expressions.ts`,
  `rust/expressions.ts`, `lower.ts`, `rust/types.ts` and `resolved-contracts.ts`.

## 2. Frontmatter

### 2.1 Statements

| Statement                                               | Meaning                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------- |
| `import X from './X.xph'`                               | Component binding. Default binding only.                       |
| `import X from './x.svg'`                               | Inline SVG component. Default binding only. Static attributes. |
| `import './x.css'`                                      | Stylesheet. Side-effect form only.                             |
| `import type { T } from './m'` (`.ts`, `.d.ts`, no ext) | Types, resolved syntactically from that module (§3.3).         |
| `interface T {…}`, `type T = …` (optionally `export`)   | Type declarations (§3). `Props` and `Server` are special.      |
| `declare const x: T`                                    | Type-only declaration (e.g. a `unique symbol` brand).          |
| `const x = <literal>` (optionally `export`)             | Constant (§2.2).                                               |

These statements form the **literal tier**: nothing runs. A component enters the **runtime
tier** when its frontmatter has any of the following, or its template calls a frontmatter
binding (`{format(title)}`, `{label.toUpperCase()}`; §2.3):

| Statement                                                                | Runtime reason (`CompileResult.runtime`) |
| ------------------------------------------------------------------------ | ---------------------------------------- |
| value import (`import { a } from './m'`, `'pkg'`), or `import './setup'` | `import '<path>'`                        |
| `const` whose initializer is not a literal (§2.2)                        | `const <name>`                           |
| function declaration                                                     | `function <name>`                        |
| expression statement                                                     | `statement`                              |
| `if`                                                                     | `if statement`                           |
| `for`, `for…of`, `while`                                                 | `loop`                                   |
| template call to a frontmatter binding                                   | `call <callee>(…)`                       |

The first one found is the reason. A runtime-tier component runs its whole frontmatter, and
its constants are the values the run produces. Anything else (`let`/`var`, classes, enums,
namespaces) is an error: `Unsupported frontmatter statement: <kind>`.

### 2.2 Constants

In the literal tier a `const` is read from its syntax, never run. Its initializer is a
**literal**:

- a string, a no-substitution template, a number (optionally with unary `-`), `true`, `false`
  or `null`;
- an array of literals (no spreads or holes), or an object of literals with identifier, string
  or number keys, including shorthand `{ name }` (no spreads, computed keys or methods);
- `a + b` where both sides are string literals;
- a reference to an earlier constant;
- any of these wrapped in `( )`, `as T` (including `as const`) or `satisfies T`.

Otherwise the component is in the runtime tier (§2.1). Either way, a constant that the
template reads must be plain data: `null`, a string, a finite number, a boolean, or an array
or plain object of plain data (`Template build-time bindings must be serializable
constants.`). Values that are only used by build-time calls, such as helpers and class
instances, may be anything.

The type of a constant is:

1. its annotation, when it has one written in the type language (§3), and the value must be
   assignable to that type; else
2. **the type of its value** (§3.4).

### 2.3 Node runtime

Runtime-tier frontmatter (§2.1) and type providers (§3.5) run in Node. Literal-tier
components never start it.

- **Process**: `node` from `PATH`, or `XPH_NODE` when set. Node ≥ 22.18, which strips
  TypeScript types itself. It starts lazily, when the first runtime-tier component or provider
  call is compiled, and serves the whole build.
- **Protocol**: the compiler embeds a small ESM runner and sends it newline-delimited JSON
  requests on stdin:
  - `{ kind: 'frontmatter', file, code, calls }`: `code` is the frontmatter, and `calls` are the
    template's build-time call expressions in lowering order. The runner bundles `code` with
    the module resolution of `file`'s directory, runs it once, and then runs each call exactly
    once, in order, against that scope (a helper may mutate frontmatter state). The reply is
    `{ constants, calls: [value…] }`: the constants the template reads, and the call results,
    which are each checked as in §2.2.
  - `{ kind: 'provider', module, export, args }`: §3.5. The reply is the contract.
  - Errors reply `{ error: { message, file?, line?, column? } }`.
- **Environment**: full Node (`require`, `process`, `Buffer`, `TextEncoder`, …). It is trusted
  project code, exactly as in the TypeScript compiler's `vm` context, and not a sandbox.
- **Inputs**: a module resolve hook records every file the runner loads, except under
  `node_modules`. They are build inputs (`cargo:rerun-if-changed` and dev watch).
- **Limits**: 2 s per run or call. On timeout the process is killed and the next request
  starts a new one.
- **Errors**: if Node is missing or too old,
  `<file>: <reason> needs Node.js >= 22.18; install it or set XPH_NODE.` The reason is the
  runtime reason (§2.1) or `type provider <N>`. Frontmatter errors are
  `Frontmatter: <message>`, and failed calls are `Build-time call: <message>` on the call, as
  in the TypeScript compiler.

## 3. Types

### 3.1 Grammar

```
Type      := Union
Union     := Primary ('|' Primary)*
Primary   := 'string' | 'number' | 'boolean' | 'null' | 'undefined'
           | StringLit | NumberLit | '-' NumberLit | 'true' | 'false'
           | Primary '[]' | 'Array<' Type '>' | 'ReadonlyArray<' Type '>'
           | 'Record<' ('string' | 'number') ',' Type '>'
           | '{' Member* '}'
           | Name                      -- local or imported interface/alias
           | Name '<' Type (',' Type)* '>' -- only a type provider (§3.5)
           | 'typeof' Name              -- type of a build-time constant (§3.4)
           | '(' Type ')'
           | FnType                     -- only in Server (§3.2)
Member    := Key '?'? ':' Type ';'?
           | '[' Ident ':' ('string' | 'number') ']' ':' Type
           | Key '(' Params ')' ':' Type -- method, only in Server
           | 'readonly' Member
FnType    := '(' Params ')' '=>' Type
Interface := 'interface' Name ('extends' Name (',' Name)*)? '{' Member* '}'
Alias     := 'type' Name '=' Type
```

Not supported (`Unsupported type for the Rust target: <text>` /
`Unsupported contract: <text>`): generic declarations and references other than
`Array`/`ReadonlyArray`/`Record`, intersections, tuples, template literal types,
`keyof`/`unique symbol`/`symbol`, mapped, conditional and indexed access types, `any`,
`unknown`, `object`, `bigint`, enums, recursive types.

`any` and `unknown` are the exception for **values**. They become `json` (an untyped
`serde_json::Value` in Rust) when inferred, but they cannot be written in contracts.

### 3.2 Internal types

These are the existing `RT` from `rust/types.ts`, shared by both emitters:

| Written                                 | Type                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------- |
| `string`, `number`, `boolean`           | `string`, `number`, `bool`                                              |
| `null`, `undefined`                     | `unit`                                                                  |
| `'a'`                                   | `enum{a}` (widened to `string` for values, §3.4)                        |
| `1`, `true`                             | `number`, `bool`                                                        |
| `T[]`                                   | `vec(T)`                                                                |
| `Record<string, T>`, `{[k: string]: T}` | `map(T)`                                                                |
| object with fields (+ index signature)  | `struct{fields, extra?}`                                                |
| `T \| null`, `x?: T`                    | `option(T)`                                                             |
| union of string literals                | `enum{…}`                                                               |
| union of literals and `string`          | `string`                                                                |
| union of mixed scalars                  | `scalar`                                                                |
| union of objects or arrays              | `union` (tagged when a common literal field distinguishes every member) |
| `(a: A) => R`                           | `fn`                                                                    |

Union normalization follows `unionType` in `rust/types.ts`.

**Contracts** are the `Props` and `Server` declarations:

- Both must be object types.
- `Props` may not contain functions.
- `Server` functions must be required top-level fields (methods). No overloads.
- `extends` merges the fields of local object types. A field that conflicts with an inherited
  one is an error.

### 3.3 Name resolution

A name resolves in this order:

1. `interface` or `type` declarations in the same frontmatter;
2. `import type` bindings, resolved by parsing the target module (`.ts`, `.d.ts`, or a
   package's `types`) and reading its exported interfaces and aliases with the same grammar,
   transitively. The module is not executed, unless the name is a type provider (§3.5).

An unresolved name is `Unknown contract <name>.`

### 3.4 Types of values

Constants are typed from their value:

- `null` → `unit`, string → `string`, number → `number`, boolean → `bool`;
- array → `vec(U)`, where `U` normalizes the union of the element types (an empty array is
  `vec(json)`);
- plain object → `struct` with every key required.

`typeof x` in a type position is this type. For a `const` with an annotation, it is the
annotation.

### 3.5 Type providers

A type provider lets a package keep type-level TypeScript for the editor, and give the compiler
the same type computed at build time. The package exports a type and a value with the same
name:

```ts
// xph-wordpress/acf
export type AcfServer<T> = FieldsToObject<…>; // read by the editor and the language server
export const AcfServer = defineType((group) => groupContract(group)); // run by the compiler
```

The component keeps writing `page: AcfServer<typeof landing>`.

- **Recognition**: a type reference `N` or `N<A…>` is a provider call when `N` is imported
  (`import type` included) from a module whose export `N` is a value carrying a function at
  `Symbol.for('xph.type')`. `defineType(fn)` from `xph` sets that property. Adapters may set it
  themselves to avoid a runtime dependency on `xph`.
- **Arguments**: each type argument is passed as a JS value:
  - `typeof x` passes the build-time value of `x`. Modules imported with `import type` are
    evaluated for this.
  - A literal type passes its value.
  - Any other type in the grammar passes its contract (below).
- **Result**: a contract as JSON, in the existing `Contract` schema (`packages/xph/src/types.ts`),
  plus an optional `name` on objects and unions that names the generated Rust type. The result
  is validated against the §3.1–§3.2 rules for the position it is used in. An invalid result is
  `Type provider <N> returned an invalid contract: <reason>.`
- **Evaluation**: in Node (§2.3), once per distinct provider and argument values per
  build. The provider's module files and the argument modules are build inputs.
- **Agreement**: the editor sees the TypeScript type, and the compiler sees the provider. The
  package owns keeping them equal. The recommended test resolves both and compares contracts:
  the TypeScript side through `resolved-contracts.ts` (while it exists, then as a test-only
  helper), the provider side through the Node runner.

## 4. Request-time expressions

Expressions appear in `{…}` children and attribute values, and are written in the language
below. An expression that depends only on literals and frontmatter constants is folded to a
literal (`staticValue` today). Calls to frontmatter bindings run at build time (runtime tier,
§2.1), and their results must fit the type the template uses them as.

Every rule here applies to both targets with the same message; neither target accepts an
expression the other rejects (`tests/target-parity.test.ts`). The rules that come from Rust's
typed output are shared too:

- `a[key]` with a key that is not a constant string needs an array, a dictionary, or
  `any`/`unknown`: `Dynamic property access requires an array or dictionary.`
- property access on strings, numbers, booleans and arrays (except array `.length`):
  `Unsupported property access.`
- array literals take no spreads or holes (`Array spreads are unsupported.`) and are never
  tuples (`Unsupported array literal.`); slot arguments take no spreads (`Slot arguments
  cannot be spread.`);
- a build-time value must fit its type: `A build-time value is missing.`, `Unexpected value
  <v>.`, `Expected an array build-time value.`;
- shorthand properties `{ name }` are allowed.

`null` and `undefined` are one value at request time: `===` treats them as equal, as do `??`
and `?.`.

### 4.1 Bindings

| Name                      | Type                                                    |
| ------------------------- | ------------------------------------------------------- |
| `props`                   | `Props`                                                 |
| `server`                  | `Server`                                                |
| `xph.slots.render`        | `(name: string, args?: unknown[]) => string` (raw HTML) |
| `xph.self`                | the component itself, as an element `<xph.self …/>`     |
| frontmatter constants     | §3.4                                                    |
| `map` callback parameters | item: element type, index: `number`                     |
| slot callback parameters  | their annotations (required)                            |
| `undefined`               | `unit`                                                  |

### 4.2 Forms

| Form                                            | Rule                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| literals: string, number, `true`/`false`/`null` | their scalar type                                                                                                                                           |
| `a.b`, `a?.b`                                   | `a` is a struct, map, union (§4.4) or json; `?.` lifts over `option`                                                                                        |
| `a[k]`, `a?.[k]`                                | `vec` with a number index → `option(T)`; `map` with a string key → `option(T)`; struct with a literal key; struct with an index signature and a dynamic key |
| `a.length`                                      | `a` is a `vec` (strings are rejected: PHP and JS count differently)                                                                                         |
| `[…]`, `{k: v, k}`                              | typed by context (§6), otherwise from their elements; no spreads, no computed keys                                                                          |
| `!a`                                            | `bool`; uses truthiness                                                                                                                                     |
| `-a`, `+a`                                      | `a: number`                                                                                                                                                 |
| `+`                                             | both `number` → `number`; both string-like → `string`; otherwise an error                                                                                   |
| `- * / ** < > <= >=`                            | both `number`                                                                                                                                               |
| `=== !==`                                       | both scalar (or `option` of a scalar)                                                                                                                       |
| `&& \|\|`                                       | JS semantics; type is the union of the right operand and the narrowed left operand (§5)                                                                     |
| `??`                                            | left `option(T)` or `unit`; type `T \| right`                                                                                                               |
| `c ? a : b`                                     | `a \| b`, with `c` narrowing each branch                                                                                                                    |
| `(e)`                                           | `e`                                                                                                                                                         |
| `server.m(args)`                                | a declared Server method; positional arguments assignable to its parameters; no `?.`, no spread                                                             |
| `xph.slots.render(name, [args])`                | 1–2 arguments; no spread                                                                                                                                    |
| `list.map((item, i) => markup)`                 | only in markup position (§7); expression body; 1–2 untyped identifier parameters                                                                            |
| `(a: A, b: B) => markup`                        | slot callback, only as a direct child of a component; typed parameters; expression body                                                                     |
| JSX                                             | markup; a value only as a component prop (type `string`, branded as markup)                                                                                 |

Not supported at request time: template literals, `%`, `==`/`!=`, `typeof`, `as`, `!`
(non-null), `satisfies`, calls other than the ones above, `new`, assignment, increment and
decrement, `async`, `await`, regex literals, spreads, tagged templates and block-bodied arrows.
The error is `Unsupported expression: <kind>.`, or the specific message listed in §9.

### 4.3 Render positions

| Position                     | Allowed type                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| text child, attribute value  | scalar: `string \| number \| bool \| unit` and unions of them (`option(scalar)`)                                  |
| `style`                      | `string`, or an object whose values are `string \| number \| unit`                                                |
| `class:list`                 | string, array of class values, object of conditions, or a ternary of these                                        |
| `{...spread}` on an element  | an object with scalar values; names match `[a-zA-Z_][\w.-]*`; no `on*`, no `slot`; `style` follows the style rule |
| `{...spread}` on a component | an object, assignable to the child's props (§6)                                                                   |
| dynamic element name         | `string`                                                                                                          |
| `set:html`, `set:text`       | scalar                                                                                                            |

### 4.4 Union members

`u.f` on a `union` matches over the variants that declare `f`. For a tagged union and its tag
field, the result is the `enum` of the tags. When some variants lack `f`, the access is
allowed only if narrowing (§5) has excluded them. This is stricter than the runtime `Err` arm
the Rust emitter adds today, and that arm remains as a fallback.

### 4.5 Truthiness

JavaScript truthiness, implemented by `xph::truthy` / `\Xph\truthy`. `bool` conditions are used
directly.

## 5. Narrowing

A **reference** is `props`, `server`, a constant or a parameter, followed by `.name` or
`[literal]` accesses (an access path). Narrowing records facts about references:

| Test                                           | True branch                                                                | False branch                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------- | --------------------------------------------- |
| `r` (truthiness)                               | `option` unwraps; falsy literal members (`false`, `''`, `0`) leave a union | `true` and object/array members leave a union |
| `r === null`, `r === undefined`                | —                                                                          | `option` unwraps                              |
| `r !== null`, `r !== undefined`                | `option` unwraps                                                           | —                                             |
| `r.tag === 'v'`, where `r` is a tagged `union` | `r` keeps only the `v` variant                                             | `r` drops the `v` variant                     |
| `r.tag !== 'v'`                                | the reverse                                                                |                                               |
| `!c`                                           | false branch of `c`                                                        | true branch of `c`                            |

Facts flow into:

- the right side of `&&` (true branch) and `||` (false branch);
- the branches of `?:`;
- the children of a `{c && …}` or `{c ? … : …}` markup expression.

They do not flow into arrow function bodies (`map` and slot callbacks) for property paths, to
match TypeScript, so the editor and the compiler agree. A use of an `option` where a non-option
is required, without a fact, is an error with TypeScript's wording:
`'<expr>' is possibly 'undefined'.` (or `'null'`).

## 6. Assignability

`S` is assignable to `T` (child props, server method arguments, annotated constants) when:

- `S` and `T` are the same type;
- `S` is a string literal or `enum` and `T` is `string`, or `T` is an `enum` containing all of
  `S`'s values;
- `S` is `unit` and `T` is `option(_)`, or `S` is assignable to `T'` where `T = option(T')`;
- arrays: `vec(S')` to `vec(T')` if `S'` is assignable to `T'`;
- objects: every required field of `T` is in `S` and assignable; optional fields of `T` that are
  present in `S` are assignable; `T`'s index signature accepts every field of `S`. Excess
  properties are an error only for object literals and for component attributes;
- unions: `S` is a union and every member is assignable to `T`; `T` is a union and `S` is
  assignable to some member;
- markup is assignable to `string`;
- `number` and `bool` scalars go into `scalar`, and anything goes into `json`.

Component elements also check that required props are present and that there are no unknown
props. `slot` is always allowed, and `class:list` is allowed when the child accepts `class`.

Failures use TypeScript's wording (§9): `Type '<S>' is not assignable to type '<T>'.`,
`Property '<p>' is missing in type '<S>' but required in type '<T>'.`, and
`Object literal may only specify known properties, and '<p>' does not exist in type '<T>'.`

## 7. Template

These are already restricted by `lower.ts`, and the Rust compiler keeps the same rules and
messages:

- **Nodes**: elements, components, custom elements, `Fragment`, text, comments, doctype and
  `{expressions}`.
- **Attributes**: quoted, empty, shorthand, expression, template-literal, and spreads.
  Event-handler attributes (`on*`) are rejected. Directives: `class:list`, `set:html`,
  `set:text`, `is:inline`, `is:global`, `is:server`.
- **Markup positions**: `{list.map(...)}` (a loop), `{c && <x/>}`, `{c ? <a/> : <b/>}`, and
  `{(a: A) => <x/>}` as a slot callback directly inside a component.
- **Slots**: `<slot />` and `<slot name="x" />`, `slot="x"` on children, and
  `xph.slots.render`.
- **`<xph.self …/>`**: recursion, typed as the component's own `Props`.
- **`<script>`**: bundled for the browser (rolldown in `build.rs`, see the plan).
  `<script is:inline>` is copied as is, and `<script is:server>` is code in the target
  language, passed through.
- **`<style>`**: scoped (lightningcss). `is:global`, `is:inline`.

## 8. Changes from today

Frontmatter execution is unchanged: the TypeScript compiler still runs runtime-tier
frontmatter and build-time calls (in Node's `vm`, `build-time.ts`). It only skips the run for
literal-tier components, and it reports the tier as `CompileResult.runtime`. xph-wordpress
reads a literal `block` or `template` without running anything (`export const block = { … }
satisfies Block<Props>`), and still runs `defineBlock(…)` and computed metadata. Both
production sites are literal tier once `defineBlock(…)` is swapped for the literal form, which
is optional.

| Change                                                                                                                           | Why           | Affected                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type-level TypeScript in contracts is rejected unless it is a type provider (§3.5)                                               | no TS checker | xph-wordpress exports providers for `AcfServer` and `AcfValue`, so `examples/wordpress-theme` is unchanged; `FieldsToObject<…>` used directly in fixtures is rejected |
| Generic contracts are rejected                                                                                                   | no TS checker | fixtures with `PhpFunction<T>`, `Base<T>`                                                                                                                             |
| Intersections and template literal types in contracts are rejected                                                               | no TS checker | fixtures with `string & {…}`, `` `data-${string}` ``                                                                                                                  |
| Diagnostics that the TypeScript checker reported (`source: 'typescript'`) come from the xph checker, only for the rules in §4–§6 | no TS checker | the 3 assertions in `tests/compiler.test.ts` keep their text (§9)                                                                                                     |

xph-wordpress keeps `AcfServer<typeof group>` and `AcfValue<typeof field>` by exporting type
providers next to the types (§3.5). They port `acf-generator`'s `FieldValue` table to a runtime
function. `acf-generator` and `astro-stencil` run in Node like any provider module. The core
knows only the provider protocol, so it stays framework-agnostic.

## 9. Diagnostics

The Rust compiler reuses the existing xph messages verbatim, so the tests and the LSP keep
matching. The full list is in `expressions.ts`, `rust/expressions.ts`, `lower.ts`,
`frontmatter.ts`, `contracts.ts` and `build-time.ts` (grep `fail(` and `throw new Error`).

For the errors that the TypeScript checker produces today, the xph checker uses TypeScript's
message text and `source: 'typescript'`, so existing assertions and editor output don't change:

- `'<expr>' is possibly 'undefined'.` / `'null'.`
- `Property '<p>' does not exist on type '<T>'.`
- `Cannot find name '<n>'.`
- the three assignability messages in §6.

`<T>` is printed in TypeScript syntax (`Server`, `{ name: string; }`, `"a" | "b"`). The only
new message is the missing-Node error in §2.3.

## Appendix: corpus audit (phase 1)

Counted across the test suite and examples; build-time code is the runtime tier (§2.1).

The corpus is every component compiled by the test suite (420), plus the 15 example components.
Usage counts are distinct components. Fixtures include negative tests, so use does not mean
the feature is supported.

- **Frontmatter**:
  - interfaces: 231; `.xph` imports: 54;
  - literal-data constants: 26; computed constants: 15; function declarations: 13;
    build-time calls: 3;
  - `import type` (relative or package): 14; `.ts`/`.js`/package value imports: 9;
    `.css`: 5; `.svg`: 4.
- **Types**:
  - `string` 194, `number` 54, method signatures 39, arrays 36, object literals 35,
    optional properties 30, `boolean` 22, `Record` 21, unions 20, string literals 12,
    `null` 11;
  - `extends` 8, index signatures 8, `typeof` 4, function types 4;
  - outside the grammar: user generics 2 + adapter generics 3, intersections 2, `any` 2,
    `symbol` 2, `unknown` 1, template literal type 1.
- **Expressions**:
  - member access 199, markup values 85, ternaries 49, object literals 34, `.map` 28,
    array literals 26, `&&` 23, element access 16, `??` 13, build-time calls 12,
    `xph.slots.render` 12, `===` 12, server method calls about 40;
  - `+` 7, `>` 7, `?.` 10, `.length` 9, `||` 5, `/` 4, unary `-` 4, `!` 4, `-` 2, `*` 2,
    `**` 2, `<` 2, `!==` 2;
  - everything else in the corpus (`.toUpperCase()`, `.toFixed()`, `.at()`, `async` arrow,
    block-bodied arrow) is in negative tests or is build-time.
- **Template**: 51 `<script is:server>`, 44 `<style>`, 40 spreads, 18 `class:list`,
  26 `set:*`, 2 `<xph.self>`.

§4 is the request-time language the current compiler accepts, so every positive use in the corpus fits it by construction. The one exception to check in phase 2 is §4.4, which is stricter than today's runtime `Err` arm. The out-of-grammar
types in §8 are the only ones that need product changes.
