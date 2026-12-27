<?php

// Render the fixtures with the source next to these tests, which can be that of a release.
// Uses only Renderer's basic API, so that it also runs with earlier versions.

use Xph\Laravel\Renderer;

require dirname(__DIR__) . '/vendor/autoload.php';

function check(bool $passed, string $what): void {
  if (!$passed) throw new RuntimeException('Failed: ' . $what);
  echo 'ok: ', $what, PHP_EOL;
}

// One build per process: some versions cannot load a second runtime.
$mode = $argv[1] ?? null;
if ($mode === null) {
  $failed = false;
  foreach (['production', 'debug'] as $mode) {
    echo $mode, PHP_EOL;
    passthru(escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__FILE__) . ' ' . $mode, $status);
    $failed = $failed || $status !== 0;
  }
  exit($failed ? 1 : 0);
}

$build = sys_get_temp_dir() . '/xph-compatibility-' . bin2hex(random_bytes(8));
$files = new Illuminate\Filesystem\Filesystem;
$files->copyDirectory(__DIR__ . '/fixtures/' . $mode, $build);
copy(__DIR__ . '/fixtures/runtime.php', $build . '/runtime.php');
try {
  $renderer = new Renderer($build, $mode === 'debug');
  $html = $renderer->inject('<head></head><body>' . $renderer->render('resources/Page', ['title' => '<Hello>']) . '</body>');
  check(str_contains($html, '&lt;Hello&gt;') && str_contains($html, 'Child'), 'renders components');
  check(str_contains($html, '<link rel="stylesheet" href="/xph/'), 'adds styles');
  check(str_contains($html, '<script type="module" src="/xph/'), 'adds scripts');
  if ($mode === 'debug') {
    $error = null;
    try {
      $renderer->render('resources/Broken');
    } catch (Throwable $error) {
    }
    check($error !== null && count(Xph\runtimeDiagnostics($error)) === 1, 'locates errors in the source');
  }
} finally {
  $files->deleteDirectory($build);
}
