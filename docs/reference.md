# Syntax reference

## Component data

### Frontmatter

Put imports, types, constants, and helper functions between `---` fences.

```astro
---
const name = 'xph';
const links = [{ href: '/', label: 'Home' }];
---

<h1>{name}</h1>
{links.map((link) => <a href={link.href}>{link.label}</a>)}
```

### Build-time code

Frontmatter runs during compilation in Node. It can import `.ts` and `.js` files
and packages, and use `const`, functions, `if`, `for`, `for…of` and `while`.
Helper calls in templates also run at build time, so they cannot take `props` or
`server` values. Their results, and constants the template reads, must be
serializable.

```astro
---
import { slugify } from './text';
const name = 'xph';
function upper(value: string) {
	return value.toUpperCase();
}
---

<h1 id={slugify(name)}>{upper(name)}</h1>
```

### Typed props

Declare inputs with `Props` and read them through `props`.
Contracts support primitives, arrays, records, aliases, and unions, including
imported and generic types that resolve to supported shapes. Types are checked
at build time; the PHP and JavaScript targets do not validate values when rendering.

```astro
---
export interface Props {
	title: string;
	size?: 'small' | 'large';
	items: { name: string; price: number }[];
}
---

<h1>{props.title}</h1>
```

### Server data

One `<script is:server>` block runs before each render, for request-time work.
It is written in the language of the project's `target`, reads the props and returns
data matching `Server`, which the template reads through `server`.

```astro js
---
export interface Server {
	year: number;
}
---

<script is:server>
	return { year: new Date().getFullYear() };
</script>

<p>{server.year}</p>
```

### Server methods

Declare top-level methods or function properties on `Server`, and return a function
for each. Parameters and return values need explicit types in the contract;
rest parameters and nested methods are unsupported.

```astro js
---
export interface Server {
	upper(value: string): string;
}
---

<script is:server>
	return { upper: (value) => value.toUpperCase() };
</script>

<h1>{server.upper('hello')}</h1>
```

### JavaScript server data

With `target: 'js'`, the server script is the body of an async TypeScript
function that receives `props` and returns `Server`. Imports are relative to
the component, and `xph check` type-checks the block. See the JavaScript guide.

```astro js
---
export interface Props {
	userId: number;
}

export interface Server {
	name: string;
	label(text: string): string;
}
---

<script is:server>
	import { findUser } from '../lib/users.ts';

	const user = await findUser(props.userId);
	return { name: user.name, label: (text) => `${text}:` };
</script>

<p>{server.label('Name')} {server.name}</p>
```

### PHP server data

With `target: 'php'`, the server script is the body of a PHP function that
receives `$props` and returns an array. Omit the `<?php` tag. Server methods are
closures; their numeric parameters should accept `float` or `int|float`. See the
PHP guide.

```astro php
---
export interface Props {
	items: string[];
}

export interface Server {
	itemCount: number;
	label(name: string): string;
}
---

<script is:server>
	return [
		'itemCount' => count($props['items']),
		'label' => static fn (string $name): string => $name . ':',
	];
</script>

<p>{server.label('Items')} {server.itemCount}</p>
```

### Rust server data

With `target: 'rust'`, the server script is the body of an async Rust
function that receives `props: &Props` and ends in `Server { … }`. It can
`.await`, and `?` works on any error. Field names
are snake case (`itemCount` becomes `item_count`), and server methods are
closures. See the Rust guide.

```astro rust
---
export interface Props {
	items: string[];
}

export interface Server {
	itemCount: number;
	label(name: string): string;
}
---

<script is:server>
	Server {
		item_count: props.items.len() as f64,
		label: |name: &str| format!("{name}:"),
	}
</script>

<p>{server.label('Items')} {server.itemCount}</p>
```

### Go server data

With `target: 'go'`, the server script is the body of a Go function that
receives `ctx` and `props *Props` and returns a `Server` struct. Field names are exported
PascalCase (`itemCount` becomes `ItemCount`), and server methods are `func`
fields. See the Go guide.

```astro go
---
export interface Props {
	items: string[];
}

export interface Server {
	itemCount: number;
	label(name: string): string;
}
---

<script is:server>
	return Server{
		ItemCount: float64(len(props.Items)),
		Label:     func(name string) string { return name + ":" },
	}
</script>

<p>{server.label('Items')} {server.itemCount}</p>
```

### Server code in a file

Server code can also be in a file beside the component, named after the target's language:
`Card.xph.js` (or `.ts`), `Card.xph.php`, `Card.xph.rs` or `Card.xph.go`. A component with
several of these files compiles to each of those targets.

The file holds what the `<script is:server>` block would. A PHP file can start with `<?php`, and a
Go file must start with `//go:build ignore`, so that Go does not build it by itself. For example,
`Card.xph.js`:

```js
return { year: new Date().getFullYear() };
```

### Shared server code

To use the same server code in several components, put it in a file whose name ends in
`.server.xph`, with a `Server` contract and a server block, but no markup. For example,
`Format.server.xph`:

```astro js
---
export interface Props {
	currency: string;
}

export interface Server {
	price(amount: number): string;
}
---

<script is:server>
	return { price: (amount) => props.currency + amount.toFixed(2) };
</script>
```

### Using shared server code

Import the file like a component, and read what its block returns in a callback:

```astro
---
import Format from './Format.server.xph';

export interface Props {
	amounts: number[];
}
---

<Format currency="$">
	{({ price }) => (
		<ul>
			{props.amounts.map((amount) => <li>{price(amount)}</li>)}
		</ul>
	)}
</Format>
```

## Expressions & control flow

### Text & expressions

Put values or expressions in braces to insert text, join strings, or calculate
numbers with `+ - * / **`. Template literals join text with strings and
numbers; give optional values a fallback with `??`. Dynamic text is HTML-escaped. Strings and
numbers render as text; booleans, `null`, and
`undefined` render nothing. Arrays and objects must be used in a
list, spread, or other supported expression.

```astro
<h1>{props.title}</h1>
<p>{'Hello, ' + props.name}</p>
<a href={`/users/${props.id}?tab=${props.tab ?? 'posts'}`}>Profile</a>
<p>Total: {props.price * props.quantity}</p>
```

### Property access & fallbacks

Use dot or bracket access, including array indexes. Optional access
`?.` handles missing values; `??` supplies a fallback for
null or undefined. `null` and `undefined` compare equal (`x === null` is
true for a missing value), on every target. Array `length`
is supported; string indexing and string length are not. Bracket access
with a computed key needs an array or a dictionary (`Record` or an index
signature).

```astro
<p>{props.user?.name ?? 'Guest'}</p>
<p>{props.items[0] ?? 'Empty'}</p>
<p>{props.items.length}</p>
```

### Operators

Use `+ - * / **` and `< <= > >=` with numbers;
`+` also joins two strings. Use `=== !==` for scalar
equality, `! && ||` for logical operations, and unary
`+ -` for numbers. Parentheses group expressions.

```astro
<p>{(props.price * props.quantity) + 5}</p>
<p>{props.status === 'ready' ? 'Ready' : 'Waiting'}</p>
<button disabled={!props.ready || props.busy}>Save</button>
```

### Conditional content

Use `&&` to show content, `||` to show a fallback,
or a ternary to choose a branch. Conditions use JavaScript truthiness:
`false`, `null`, `undefined`, `0`, and `""` are falsy; objects and arrays are truthy.

```astro
{props.visible && <p>Hello!</p>}
{props.visible || <p>Nothing to show.</p>}
{props.signedIn ? <a href="/account">Account</a> : <p>Sign in</p>}
```

### Lists

Use `.map()` with an arrow callback that only returns a value, as an expression
or a single `return`. Its optional second parameter is the zero-based index.
Use `&&` in the callback to skip items, and prepare sorted lists in the server
block. Write `(props.items ?? []).map(…)` for an optional array.

```astro
<ul>
	{props.items.map((item, index) => <li>{index + 1}. {item}</li>)}
	{props.users.map((user) => user.active && <li>{user.name}</li>)}
</ul>
{props.items.length === 0 && <p>No items yet.</p>}
```

## HTML & attributes

### HTML, SVG & comments

Write ordinary HTML, SVG, custom elements, and HTML comments. Comments remain in
the output. URL attributes are checked for unsafe schemes; invalid attributes,
event handlers, and `srcdoc` are rejected.

```astro
<!-- This comment appears in the rendered HTML. -->
<svg viewBox="0 0 24 24">
	<circle cx="12" cy="12" r="10" />
</svg>
<my-element data-label="Hello"></my-element>
```

### HTML whitespace

Static whitespace is compressed by default; dynamic values and
whitespace-sensitive content such as `<pre>` are preserved. Set
`compressHTML: false` to keep template spacing as written.

```astro
<!-- Expressions preserve the supplied whitespace. -->
<pre>{'First line\n  Indented line'}</pre>
```

### HTML attributes

Use native names such as `class` and `for`. `false` leaves out HTML's boolean attributes, such
as `disabled`, but is written as `"false"` in others. Use `undefined` to leave those out:
`title={props.busy ? 'Saving' : undefined}`.

`style` accepts a CSS string or an object.

```astro
<label for="name">Name</label>
<input id="name" disabled={props.disabled} />
<p aria-hidden={props.disabled}>Status</p>
<div
	style={{
		backgroundColor: 'navy',
		'font-size': '14px',
		'--accent': 'gold',
		opacity: 0.8,
	}}
/>
```

### Attribute & prop spreads

Spread an object onto HTML or a component. Later values override earlier ones.
HTML attribute values must be scalar; component props can contain arrays and
records matching their contracts.

```astro
<button {...props.attrs} id="save">Save</button>
<Card {...{ title: props.title }} />
```

### Dynamic HTML tags

Use an uppercase binding or a property containing an HTML tag string. Dynamic
tags support attributes, content directives, and scoped styles. They select HTML
elements, not components; executable or document-changing tags such as script,
style, and iframe are restricted.

```astro
---
export interface Props { tag: 'section' | 'article' }
const Tag = 'section';
---

<Tag>Fixed tag</Tag>
<props.tag>Tag from props</props.tag>
```

## Components & slots

### Components

Import a `.xph` component with a default binding and pass its declared props.

```astro
---
import Card from './Card.xph';
---

<Card title="Hello" />
```

### Components from packages

Import components of npm packages by path, or by name if the package has an index file. This also
works with index files of your own.

A package publishes its `.xph` files as they are. Its index file exports them with
`export { default as Button } from './Button.xph';`. To render one from your application, use its
name with the package's: `npm/ui/Button`.

```astro
---
import Card from 'ui/Card.xph';
import { Button } from 'ui';
import * as UI from 'ui';
---

<Card title="Hello" />
<Button />
<UI.Button />
```

### Recursive components

Use `<xph.self>` to render the current component without an import. Add a
condition that stops recursion.

```astro
---
export interface Props { depth: number }
---

<p>{props.depth}</p>
{props.depth > 0 && <xph.self depth={props.depth - 1} />}
```

### Default slots

In the child component, use `<slot>` for content passed between
its opening and closing tags. Optional fallback content appears when the slot is
not supplied.

```astro
<!-- Card.xph -->
<article>
	<slot>Nothing here yet.</slot>
</article>

<!-- Parent (imports Card) -->
<Card>
	<p>Inside the card</p>
</Card>
```

### Named slots

Match a child’s literal `slot` name with
`<slot name="…">`. Assigned elements must be direct children of
an imported component. Multiple children with the same name render in order.

```astro
<!-- Card.xph -->
<slot name="header">Default heading</slot>

<!-- Parent (imports Card) -->
<Card>
	<h2 slot="header">News</h2>
</Card>
```

### Rendering slots

`xph.slots.render(name, args?)` renders a slot to an HTML string at
request time. Missing slots return an empty string. Interpolation escapes
the result; use `set:html` to insert its markup.

```astro
<div set:html={xph.slots.render('default')} />
<header set:html={xph.slots.render('header')} />
```

### Slot callbacks

Pass positional arguments as an array to `xph.slots.render()`. The
parent supplies an expression-bodied callback with explicitly typed parameters.
For a named callback slot, wrap it in `<Fragment slot="…">`.
Ordinary slot content ignores arguments; callback argument types are not checked
across components.

```astro
<!-- List.xph (items: string[] in Props) -->
{props.items.map(item => (
	<p set:html={xph.slots.render('default', [item])} />
))}

<!-- Parent (imports List) -->
<List items={['Hello', 'World']}>
	{(item: string) => <strong>{item}</strong>}
</List>
```

### Fragments

Group elements without adding an HTML wrapper using `<>` or
`<Fragment>`. Built-in `Fragment` accepts an optional `slot` attribute for grouping
named content and `set:html` for inserting HTML without a wrapper.

```astro
<>
	<h2>Title</h2>
	<p>Details</p>
</>

<Card>
	<Fragment slot="header">
		<h2>News</h2>
		<p>Today’s updates</p>
	</Fragment>
</Card>
```

## Template directives

### Conditional classes

`class:list` combines strings, numbers, nested arrays, and truthy
object keys with an ordinary `class`. False, nullish, and zero
entries are skipped. On components it passes the resulting string as a
`class` prop.

```astro
<div class="panel" class:list={[
	'rounded', ['bordered'], { active: props.active },
]} />
```

### Text & HTML directives

`set:text` inserts escaped text; `set:html` inserts
trusted or sanitized HTML without escaping. Use one directive on an HTML element
without children. `set:html` also works on `<Fragment>`. They do not work on
components, slots, scripts, or styles.

```astro
<h2 set:text={props.title} />
<div set:html={props.html} />
```

## Styles & browser scripts

### SVG components

Import an SVG file with a default binding and render it as an inline component:

```astro
---
import Logo from './logo.svg';
---
<Logo width={48} height={48} class="logo" aria-label="Site logo" />
```

Attributes on the component override those on the SVG root, and scoped styles can
target the root. SVG files are inlined as they are, so use only trusted ones.

### SVG files in the browser

In browser scripts and islands, an imported SVG file is an object with its `src`, `width`
and `height`. If your own server sends the assets, serve `.svg` files as `image/svg+xml`.

```tsx
import logo from './logo.svg';

export default () => <img src={logo.src} width={logo.width} height={logo.height} alt="" />;
```

### Scoped & global CSS

`<style>` scopes selectors and keyframe names to the component.
`is:global` disables scoping for the entire style block. Use `:global(...)`
to leave only part of a selector unscoped: `article :global(h1)` scopes
`article` while allowing it to target any descendant `h1`. Styles and browser
scripts are bundled into external assets; your target's renderer writes the tags
that include them.

```astro
---
import './styles.css';
---

<style>
	h1 { color: olive; }
</style>

<style is:global>
	body { margin: 0; }
</style>
```

To let a parent's scoped styles match an element in a child component, spread
`{...props}` onto that element. With `scopedStyleStrategy: 'class'` or `'where'`,
`class={props.class}` is enough.

### Sass

Install `sass`, then use `<style lang="scss">` or `<style lang="sass">`, or import `.scss` and
`.sass` files.

```astro
---
import './site.scss';
---
<style lang="scss">
	@use './colors';
	h1 { color: colors.$brand; }
</style>
```

### CSS Modules

Import a `.module.css`, `.module.scss` or `.module.sass` file to use its classes by name, in
components, browser scripts and islands.

```astro
---
import styles from './card.module.css';
export interface Props { size: 'small' | 'large'; active: boolean }
---
<div class={styles[props.size]} class:list={{ [styles.active]: props.active }} />
```

### PostCSS

xph uses your project's PostCSS configuration, such as `postcss.config.mjs` or the
`postcss` field in `package.json`. Install the plugins you use in your project:

```js
// postcss.config.cjs
module.exports = {
	plugins: [require('autoprefixer')],
};
```

The plugins also run on the CSS of islands and on imported CSS, each file by itself.

### Tailwind CSS

Install `tailwindcss` and `@tailwindcss/postcss`, add `'@tailwindcss/postcss': {}` to the
PostCSS plugins, and import a stylesheet with `@import "tailwindcss";` in your layout.
Classes work in templates and in islands. To use `@apply` in another stylesheet, a
`<style>` or an island's CSS, add `@reference`:

```css
/* Card.vue's <style>, or a file that Card.tsx imports */
@reference "../tailwind.css";
.card { @apply rounded-md p-4; }
```

### CSS scoping strategies

Set `scopedStyleStrategy` to `'attribute'` (default),
`'class'`, or `'where'`. Use `'where'` to scope
styles without adding selector specificity, making them easier to override.

```typescript
// xph.config.ts
export default {
	target: 'js',
	srcDir: 'src',
	scopedStyleStrategy: 'where',
};
```

### Browser scripts & events

Plain scripts run in the browser and support TypeScript and imports. Use event
listeners instead of HTML event-handler attributes.

```astro
<button id="save">Save</button>
<script>
	document.querySelector('#save')?.addEventListener('click', () => {
		console.log('Saved');
	});
</script>
```

### Inline scripts & styles

Add `is:inline` to render a script or style in place. Content and
static attributes stay as written: inline assets skip bundling, CSS scoping, and
deduplication. Use plain JavaScript; dynamic attributes are unsupported.

Without `is:inline`, `<script src="./menu.ts">` bundles a file of the project.

```astro
<script is:inline>
	console.log('Hello');
</script>

<script is:inline src="/browser.js" defer></script>

<style is:inline>
	body { margin: 0; }
</style>
```

### Path aliases

Aliases from `paths` in `tsconfig.json` work in all imports, including those in CSS and Sass.

```astro
---
import Card from '~/ui/Card.xph';
import '~/styles/site.css';
---
<Card />
<script>
	import { track } from '~/lib/track';
	track('view');
</script>
```

### Alpine, Hotwire and Livewire

Write the attributes of Alpine, Turbo, Stimulus and Livewire as their docs show them.

```astro
---
export interface Props { id: number; open: boolean }
---
<div x-data={JSON.stringify({ open: props.open })}>
	<button @click="open = !open">Toggle</button>
	<a x-show="open" href={`/items/${props.id}`} data-turbo={false}>Open</a>
</div>
<script>
	import Alpine from 'alpinejs';
	import '@hotwired/turbo';
	Alpine.start();
</script>
```

Scripts don't run again when a library changes the page: use a custom element, or an event such
as `turbo:load`. When you send only a part of a page, the page must already include the styles
and scripts of its components.

[Islands](#islands) start over when a library morphs the page. To keep their state, put them in
an element with `wire:ignore`, or with `data-turbo-permanent` and an `id`.

### Passing data to the browser

Browser scripts cannot access `props`, `server`, or
frontmatter bindings. Pass scalar data through HTML data attributes and read it
from the DOM. Runtime interpolation inside scripts and styles is unsupported.

```astro
<p id="greeting" data-name={props.name}></p>
<script>
	const el = document.querySelector<HTMLElement>('#greeting');
	if (el) el.textContent = 'Hello, ' + el.dataset.name;
</script>
```

## Islands

### Adding a framework

A React, Preact, Vue or Svelte component in a template is an island: the server
sends its data, and the browser loads and renders it. Install the framework and
add its renderer: `xph/react`, `xph/preact`, `xph/vue` or `xph/svelte`.

If islands import stylesheets or SVG files, add `"xph/client"` to `types` in
`tsconfig.json`, so that TypeScript accepts them.

```ts
// xph.config.ts
import react from 'xph/react';
import vue from 'xph/vue';

export default {
	target: 'js',
	renderers: [react(), vue()],
};
```

### Using an island

The `fallback` slot shows until the island renders. Islands have no HTML from the
server, so keep content that search engines need in the template.

```astro
---
import Counter from './Counter.tsx';
export interface Props { count: number }
---
<Counter client:visible publicClientData={{ count: props.count }}>
	<p slot="fallback">Loading…</p>
</Counter>
```

### Children and slots

Islands take children and named slots, which the server renders as HTML. In React and
Preact, the default slot arrives as `children`, and `slot="my-title"` as the `myTitle`
prop. Vue components place them with `<slot />` and `<slot name="my-title" />`. Svelte
components receive snippets, `children` and `my-title`.

```astro
---
import Dialog from './Dialog.tsx';
import Terms from './Terms.xph';
---
<Dialog publicClientData={{ open: false }}>
	<span slot="title">Terms</span>
	<Terms />
	<button slot="fallback">Open</button>
</Dialog>
```

A slot shows only where the component places it, but **everyone can read it in the
page's source**. It is HTML, not elements of the framework, so the component cannot change it.

Slots can contain other islands. They keep their state when the component renders
again, and start over when it removes a slot and adds it back, as in
`{open && children}`. To keep them, hide the slot with CSS.

A plain `<script>` in a slot's component runs before the slot is in the page. Use a
custom element or an island there. A `<script is:inline>` in a slot never runs.

### Island data

`publicClientData` holds the component's props, as JSON data. **Everyone who can
open the page can read this data.**

```astro
---
import Profile from './Profile.vue';
export interface Props { user: { name: string } }
---
<Profile publicClientData={{ user: props.user, tags: [] }} />
```

### Dates and maps

Islands can also receive `Date`, and `Map` with string or number keys. Pass them as
`DateTimeInterface` and an array in PHP, `xph::Date` and `IndexMap` in Rust, or `time.Time`
and `xph.Map` in Go. Templates can only pass them on, not read them.

```astro
---
import Calendar from './Calendar.tsx';
export interface Props { today: Date; events: Map<number, string> }
---
<Calendar publicClientData={{ today: props.today, events: props.events }} />
```

### When an island loads

An island loads right away, unless a directive says to wait: until the browser is
idle, until the island scrolls into view, or until a media query matches.
`timeout` limits the wait in milliseconds, and `rootMargin` starts loading before
the island is visible.

To handle islands that fail to load, listen for `xph:island-error` on the
document. The error is in `event.detail.error`.

```astro
---
import Chart from './Chart.tsx';
---
<Chart />
<Chart client:idle />
<Chart client:idle={{ timeout: 500 }} />
<Chart client:visible />
<Chart client:visible={{ rootMargin: '200px' }} />
<Chart client:media="(min-width: 50em)" />
```

### Editing islands

`xph dev` updates an edited island without reloading the page. React and Preact
components and Vue templates keep their state. Svelte components and edited Vue
scripts start over.

It uses the development builds of frameworks, so run `xph build` before you deploy.

```sh
npx xph dev
```

### React and Preact together

React and Preact share file extensions. To use both, say which files each handles.

```ts
// xph.config.ts
import preact from 'xph/preact';
import react from 'xph/react';

export default {
	target: 'js',
	renderers: [react({ include: '**/react/*' }), preact({ include: '**/preact/*' })],
};
```

### Setting up Vue apps

`vue({ appEntrypoint: 'src/app.ts' })` names a module that sets up each island's
Vue app, such as to install plugins.

```ts
// src/app.ts
import type { App } from 'vue';
import { createPinia } from 'pinia';

export default (app: App) => {
	app.use(createPinia());
};
```

## Differences from Astro

### Props and build-time frontmatter

Frontmatter runs once at build time, not on each request, so it cannot read
props or the request. There is no `Astro` global: read inputs as `props.name`
in the template, and don't destructure them in the frontmatter.

```astro
---
export interface Props {
	title: string;
}
// Runs at build time: no props, no request.
const site = 'xph';
---

<h1>{props.title} · {site}</h1>
```

### Request-time data

Instead of `Astro.request`, `Astro.cookies`, or `await fetch()` in the
frontmatter, do request-time work in a `<script is:server>` block in TypeScript,
PHP, Rust or Go and read its result through `server`.

```astro js
---
export interface Server {
	user: string | null;
}
---

<script is:server>
	import { currentUser } from '../lib/session.ts';

	return { user: await currentUser() };
</script>

<p>{server.user ?? 'Guest'}</p>
```

### Template expressions

Templates support a fixed set of expressions, not arbitrary JavaScript.
Method calls other than `.map()` and `JSON.stringify()`, such as `.toUpperCase()`,
`.filter()`, or `.join()`, are rejected. Compute such values in the
server block, or declare a `Server` method and call it.

```astro js
---
export interface Props {
	tags: string[];
}
export interface Server {
	tagList: string;
}
---

<script is:server>
	return { tagList: props.tags.join(', ') };
</script>

<p>Tags: {server.tagList}</p>
```

### Browser behavior

`.xph` components render on the server only. Write their browser code in a plain
`<script>` and pass it data through `data-*` attributes; there is no
`define:vars`. React, Vue and Svelte components are [islands](#islands), which
render only in the browser and take their props through `publicClientData`.

```astro
<button data-count={3}>Count</button>
<script>
	for (const button of document.querySelectorAll<HTMLElement>('[data-count]'))
		button.addEventListener('click', () => console.log(button.dataset.count));
</script>
```

### Pages and routing

xph has no routing, `getStaticPaths`, `Astro.glob`, or content collections.
Your application picks a component for each request and renders it with props.

```javascript
import Post from './views/components/Post.js';

app.get('/posts/:id', async (req, res) => {
	res.send(await Post.render({ title: await postTitle(req.params.id) }));
});
```
