# xph for Laravel

Composer package `xph/laravel` for Laravel 13 and PHP 8.3+. Render compiled xph components
from Blade with automatic CSS and JavaScript loading.

Building components requires Node.js 22.12+. Production only needs PHP.

## Install

```sh
composer require xph/laravel:^0.1
npm install --save-dev xph
```

Optionally publish the configuration:

```sh
php artisan vendor:publish --tag=xph-config
```

## Create a component

Create `resources/views/xph/component.xph`:

```astro
---
export interface Props {
    title: string;
}
---

<section class="greeting">
    <h1>{props.title}</h1>
    <button type="button" data-greeting>Say hello</button>
</section>

<style>
    .greeting { padding: 1rem; color: navy; }
</style>

<script>
    document.querySelectorAll('[data-greeting]').forEach((button) => {
        button.addEventListener('click', () => alert('Hello from xph!'));
    });
</script>
```

## Build

Create `xph.config.ts` in the Laravel application root:

```ts
export default {
	target: 'php',
	srcDir: 'resources',
	outDir: 'storage/framework/xph',
	assetBase: '/xph/',
	debug: process.env.APP_DEBUG === 'true',
};
```

Build the components and publish their assets:

```sh
npx xph build
php artisan vendor:publish --tag=xph-assets --force
```

If you change `outDir`, change `build_path` in `config/xph.php` too.

## Runtime diagnostics

To show original `.xph` source locations in Laravel's debug page and exception logs, build with
`debug: true` and enable Laravel's `APP_DEBUG`. With the config above, run:

```sh
APP_DEBUG=true npx xph build
```

The build reads `APP_DEBUG` from the shell, not from `.env`.
If you change `srcDir`, set `xph.source_path` in `config/xph.php` to the same directory.
Leave debugging disabled in production.

## Blade

Create `resources/views/welcome.blade.php`:

```blade
<!doctype html>
<html>
<head>
    <title>My page</title>
</head>
<body>
    @xph('component', ['title' => $title])
</body>
</html>
```

Return the view from `routes/web.php`, passing the component's title:

```php
use Illuminate\Support\Facades\Route;

Route::get('/', function () {
    return view('welcome', ['title' => 'Hello from Laravel']);
});
```

Component names are relative to `resources/views/xph/`, without the `.xph` extension.
For example, `@xph('nested/Card')` renders `resources/views/xph/nested/Card.xph`.
To use a different location, publish `xph-config` and update `component_prefix`.

Pass props as arrays and scalars, not Eloquent models.

Middleware adds the stylesheets and scripts of the rendered components to HTML responses.
If you cache HTML responses, cache them after this middleware has run.

## Helpers

The npm package `xph-laravel` has Laravel's helpers for components, which work the same in Laravel
for PHP, Rust and Go:

```sh
npm install --save-dev xph-laravel
```

Import them from `xph-laravel/php`, `xph-laravel/rust` or `xph-laravel/go`:

```astro
---
import { Form, Lang, Route } from 'xph-laravel/php';
---

<Form>
	{({ csrf, method }) => (
		<Route>
			{({ url }) => (
				<form method="post" action={url('/profile')}>
					<Fragment set:html={csrf} />
					<Fragment set:html={method('PUT')} />
					<Lang>{({ t }) => <button>{t('Save')}</button>}</Lang>
				</form>
			)}
		</Route>
	)}
</Form>
```

| Import  | Helpers                                                      |
| ------- | ------------------------------------------------------------ |
| `App`   | `name`, `env`                                                |
| `Form`  | `csrf`, `token`, `method(verb)`                              |
| `Lang`  | `t(key, replace?)`, `choice(key, count, replace?)`, `locale` |
| `Route` | `url(path)`, `asset(path)`                                   |
| `Str`   | `words(text, count)`                                         |

- `csrf` and `method()` are HTML, for `set:html`.
- `Form` needs a session, so use it in routes of the `web` group.
- In Go, pass the request as the context: `views.Page.RenderWithContext(r, renderer, props)`.
- `choice` takes both forms, as in `choice(':count comment|:count comments', 2)`. In Rust and Go,
  `lang/*.json` files translate the second one.

## Development and deployment

For local development, link the assets instead of publishing them. Add this entry to the
existing `links` array in `config/filesystems.php`:

```php
public_path('xph') => storage_path('framework/xph/assets'),
```

If `public/xph` already contains published assets, move that directory aside first.
Create the initial build and the link:

```sh
npx xph build
php artisan storage:link
```

Start Laravel's development command, which also runs `xph dev`:

```sh
composer run dev
```

Or run only the watcher:

```sh
npx xph dev
```

Pages reload when components change.

For deployment, build and publish the assets before serving the new release:

```sh
npx xph build
php artisan vendor:publish --tag=xph-assets --force
```

Deploy `storage/framework/xph` and `public/xph` together. Do not deploy the output of `xph dev`:
it adds a live reload script to pages.

## Streamed HTML

Set `Content-Type: text/html` and render the views inside the stream callback. Stylesheets are
added right before the first component using them, which can cause layout shifts.

```php
Route::get('/stream', function () {
    return response()->stream(function () {
        echo '<!doctype html><html><head><title>Page</title></head><body>';
        echo view('partials.greeting', ['title' => 'Hello from Laravel'])->render();
        echo '</body></html>';
    }, 200, ['Content-Type' => 'text/html']);
});
```

Here, `resources/views/partials/greeting.blade.php` contains:

```blade
@xph('component', ['title' => $title])
```

## Troubleshooting

- **Missing xph build:** run `npx xph build` and check that the compiler's `outDir`
  matches Laravel's `xph.build_path` configuration.
- **Unknown xph component:** check the component ID in `storage/framework/xph/manifest.php`.
  `xph.component_prefix` is prepended to the name passed to `@xph`.
- **CSS or JavaScript returns 404:** publish assets again and check that `assetBase`
  is `/xph/` when using the default `public/xph` destination.
- **Blade prints an old directive or configuration:** run `php artisan view:clear`
  or `php artisan config:clear` after changing the corresponding cached setup.

## Development

This package is developed in [sijad/xph](https://github.com/sijad/xph), under
`packages/xph-laravel`: open issues and pull requests there.
[sijad/xph-laravel](https://github.com/sijad/xph-laravel) is a read-only copy, which Composer
installs from.

In a checkout of sijad/xph, build xph and run the tests, which render components built with it:

```sh
pnpm install
pnpm build
cd packages/xph-laravel
composer install
composer test
```

The tests of the helpers in Rust and Go are in `tests/helpers`.

To release, add a `## x.y.z` section to the top of `CHANGELOG.md`. CI releases it once it is on
`main`. Preview it from the repository root with `node scripts/release-laravel.mjs --dry-run`. The
npm package is released by changing the version in `package.json`.
