# PHP target

xph compiles components to PHP files that your application loads through one entry point,
`xph.php`. Server blocks are written in PHP. Templates, scoped CSS and browser scripts work the
same as on the other targets and render the same HTML. It needs PHP 8.0 or newer.

## Setup

`npx xph init --template=php` creates a PHP site. To add xph to an existing project, set
`target: 'php'` in `xph.config.ts`:

```ts
export default {
	target: 'php',
	srcDir: 'src',
	outDir: 'dist', // the default for the PHP target
	assetBase: '/assets/',
};
```

Then run `npx xph build` (or `npx xph dev`, which rebuilds on changes).

The output directory contains:

| File                  | Contents                                            |
| --------------------- | --------------------------------------------------- |
| `xph.php`             | The entry point, to `require` from your application |
| `components/Page.php` | The component, with directories kept (`ui/Nav.php`) |
| `manifest.php`        | Every component with its assets                     |
| `runtime.php`         | The runtime: `\Xph\renderer()` and what it needs    |
| `assets/`             | Built CSS and JavaScript                            |

These files are owned by the build: don't edit them. Other files in outDir are kept. Deploy the
directory as it is: rendering needs neither Node.js nor a Composer package.

### Options

PHP options go in `php`:

```ts
export default {
	target: 'php',
	php: {
		executable: '/opt/php/bin/php', // checks generated code; defaults to `php` on PATH
	},
};
```

## Rendering

Create one renderer per response. It renders components and collects their stylesheets and
scripts:

```php
<?php
require __DIR__ . '/dist/xph.php';

$renderer = \Xph\renderer(['Page']);

echo $renderer->styles(); // <link rel="stylesheet" …>
echo $renderer->render('Page', ['title' => 'Hello', 'items' => ['One', 'Two']]);
echo $renderer->scripts(); // <script type="module" …>
```

Components are named by their path from `srcDir` without `.xph`, such as `ui/Nav`. Pass every
page component to `renderer()`, or to `$renderer->prepare()`, before calling `styles()`, so its
CSS and that of the components it uses are included. Serve `assets/` under `assetBase`.

The third argument of `render` fills slots, each with a function that returns trusted HTML:

```php
echo $renderer->render('Card', ['title' => 'Hi'], [
	'default' => fn () => '<p>Body</p>',
	'footer' => fn () => $footer,
]);
```

Slot content is not escaped, so don't put user input in it.

`\Xph\assets('Page')` returns the URLs a component needs, as a list of `type` (`css` or `js`)
and `url`, to write the tags yourself.

### Errors

A failed render throws an exception. Its message names only the outermost component, such as
`Render failed for component Page.xph`, so that details don't leak into pages. Following
`getPrevious()` leads through the components it passed through to the original exception.

With `debug: true` in the config, the original exception is thrown instead. After calling
`\Xph\enableRuntimeDiagnostics()`, it also records the line and column in each component, which
`\Xph\formatRuntimeError($error)` formats for a log.

### Laravel and WordPress

`npx xph init --template=laravel` adds xph to a Laravel application with the
[xph/laravel](https://github.com/sijad/xph-laravel) package, which renders components from
Blade. The `wordpress-theme` and `wordpress-blocks` templates use
[xph-wordpress](https://www.npmjs.com/package/xph-wordpress).

## Server blocks

On the PHP target, `<script is:server>` holds the body of a PHP function that receives `$props`
and returns an array matching `Server`. Leave out the `<?php` tag:

```astro
---
export interface Props {
  title: string;
  items: string[];
}
export interface Server {
  heading: string;
  count: number;
  label(name: string): string;
}
---

<script is:server>
  return [
    'heading' => strtoupper($props['title']),
    'count' => count($props['items']),
    'label' => static fn (string $name): string => $name . '!',
  ];
</script>

<h1>{server.heading} ({server.count})</h1>
<p>{server.label(props.title)}</p>
```

- The block runs each time the component renders.
- `Server` methods are closures, called while the template renders. PHP parameters that receive
  numbers should accept `float` or `int|float`.
- Props and server data are arrays with the names the contract declares. Objects are not
  converted: return arrays.

### Checks

`xph build`, `xph check` and the editor check the syntax of generated code with `php -l`, and
report errors in server blocks at their line in the `.xph` file. Where PHP is not
installed, such as in a Node.js build image, they warn and skip this check. They check syntax
only, not types.

### Editor support

`xph lsp` can proxy a PHP language server for server blocks: completion, hover,
go-to-definition, diagnostics, code actions and formatting. It runs its own process beside your
editor's.

In VS Code, the xph extension uses the Intelephense extension when it is installed. Set
`xph.php.autoDetect` to `false` to turn this off. In Neovim, the plugin uses your `intelephense`
or `phpactor` config, else `intelephense` on `PATH`. Elsewhere, or to choose the executable,
configure it in the project, which takes precedence:

```ts
export default {
	target: 'php',
	php: { languageServer: { command: 'intelephense', args: ['--stdio'] } },
};
```

## Types

Props and Server contracts map to PHP values, which generated PHPDoc describes to static
analyzers:

| TypeScript                        | PHP                                            |
| --------------------------------- | ---------------------------------------------- |
| `string`, template literal types  | `string`                                       |
| `number`                          | `int` or `float`                               |
| `boolean`                         | `bool`                                         |
| `null`, `undefined`               | `null`, or a missing key for an optional field |
| `T[]`                             | a list: an array with keys from 0              |
| `Record<string, T>`, object types | an array with string keys                      |
| Server methods                    | `\Closure`                                     |

## Differences from other targets

Templates accept the same expressions and render the same HTML on all targets. The differences:

- Components are looked up by name at run time, so a misspelled name is an exception rather than
  a build error.
- Nothing checks props at run time, and PHP does not know their types where you call `render`.
  It renders what it can from any array, so validate data from requests first.
