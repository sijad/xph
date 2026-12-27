# Changelog

## 0.1.1

Requires xph 0.1.8 or later. 0.1.0 does not work with these versions and fails with "Missing xph build".

- Support the PHP manifest and `xph.php` entrypoint that xph generates. Builds with only a
  `manifest.json` no longer work: upgrade xph with `npm install --save-dev xph@latest` and rebuild.
- Show the latest `xph dev` build at once, though OPcache still has the one before it.
- Allow one PHP process to render from several build directories.
- Keep the source locations of errors when a build is activated again before they are reported.

## 0.1.0

Initial release for Laravel 13 and PHP 8.3+.
