<?php

namespace Xph\Laravel\Tests;

use Illuminate\Filesystem\Filesystem;
use PHPUnit\Framework\Attributes\PreserveGlobalState;
use PHPUnit\Framework\Attributes\RunInSeparateProcess;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Process\PhpExecutableFinder;
use Symfony\Component\Process\Process;
use Xph\Laravel\Renderer;

/** Builds that each have their own runtime.php, as xph generates them, used by one PHP process. */
class RuntimeCopiesTest extends TestCase {
  private string $directory;

  protected function setUp(): void {
    $this->directory = sys_get_temp_dir() . '/xph-copies-' . bin2hex(random_bytes(8));
    mkdir($this->directory);
    foreach (['debug', 'production'] as $mode) {
      (new Filesystem)->copyDirectory(__DIR__ . '/fixtures/' . $mode, $this->directory . '/' . $mode);
      copy(getenv('XPH_RUNTIME_PATH') ?: __DIR__ . '/fixtures/runtime.php', $this->directory . '/' . $mode . '/runtime.php');
    }
  }

  protected function tearDown(): void {
    (new Filesystem)->deleteDirectory($this->directory);
  }

  #[RunInSeparateProcess]
  #[PreserveGlobalState(false)]
  public function test_one_process_renders_builds_with_their_own_runtimes(): void {
    $this->assertFalse(function_exists('Xph\\configure'));
    foreach (['production', 'debug', 'production'] as $mode) {
      $html = (new Renderer($this->directory . '/' . $mode))->render('resources/Page', ['title' => $mode]);
      $this->assertStringContainsString($mode, $html);
      $this->assertSame(realpath($this->directory . '/' . $mode), realpath($GLOBALS['xph_directory']));
      $this->assertFalse(\Xph\runtimeDiagnosticsEnabled());
    }

    $error = null;
    try {
      (new Renderer($this->directory . '/debug', true))->render('resources/Broken');
    } catch (\RuntimeException $error) {
    }
    $this->assertNotNull($error);
    $this->assertCount(1, \Xph\runtimeDiagnostics($error));
  }

  public function test_development_builds_drop_their_files_from_opcache_when_another_runtime_is_loaded(): void {
    // The entrypoint of an xph dev build; only the invalidation differs from a deployed one.
    file_put_contents($this->directory . '/debug/xph.php', <<<'PHP'
      <?php
      (static function () {
        if (function_exists('opcache_invalidate')) foreach (['xph.php', 'manifest.php'] as $file) @opcache_invalidate(__DIR__ . '/' . $file, true);
      })();
      require_once __DIR__ . '/runtime.php';
      \Xph\configure(__DIR__);
      PHP);
    file_put_contents($this->directory . '/script.php', <<<'PHP'
      <?php
      [, $autoload, $directory] = $argv;
      require $autoload;
      if (!function_exists('opcache_get_status') || !opcache_get_status(false)) exit('no opcache');
      $render = fn (string $mode) => (new Xph\Laravel\Renderer("$directory/$mode"))->render('resources/Page', ['title' => 'x']);
      $render('production');
      $render('debug');
      file_put_contents("$directory/debug/components/resources/Page.php", "<?php return static fn () => 'rebuilt';");
      echo $render('debug');
      PHP);
    $process = new Process([
      (new PhpExecutableFinder)->find(),
      '-d', 'opcache.enable=1', '-d', 'opcache.enable_cli=1',
      '-d', 'opcache.validate_timestamps=0', '-d', 'opcache.file_update_protection=0',
      $this->directory . '/script.php', dirname(__DIR__) . '/vendor/autoload.php', $this->directory,
    ]);
    $process->run();
    $this->assertSame(0, $process->getExitCode(), $process->getOutput() . $process->getErrorOutput());
    if ($process->getOutput() === 'no opcache') $this->markTestSkipped('OPcache is not available.');
    $this->assertSame('rebuilt', $process->getOutput());
  }
}
