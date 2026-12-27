# Changelog

## 0.1.1

- Support the builds of xph 0.1.8 and later. Older ones no longer work: upgrade with
  `npm install --save-dev xph@latest` and rebuild.
- Fix pages showing an earlier `xph dev` build because of OPcache.
- Fix a fatal error when one PHP process renders from several build directories.
- Fix debug pages missing the `.xph` source location of some errors.

## 0.1.0

Initial release for Laravel 13 and PHP 8.3+.
