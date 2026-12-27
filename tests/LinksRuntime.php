<?php

namespace Xph\Laravel\Tests;

trait LinksRuntime {
  /**
   * Give a build directory the runtime. Linked rather than copied: every build's xph.php loads its own
   * runtime.php with require_once, and PHP functions can be declared only once per process.
   */
  private function linkRuntime(string $directory): void {
    symlink(realpath(getenv('XPH_RUNTIME_PATH') ?: __DIR__ . '/fixtures/runtime.php'), $directory . '/runtime.php');
  }
}
