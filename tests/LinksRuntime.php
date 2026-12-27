<?php

namespace Xph\Laravel\Tests;

trait LinksRuntime {
  /**
   * Give a build directory the runtime. Linked rather than copied, so that all builds in this process
   * share one runtime and are activated by their own xph.php. RuntimeCopiesTest covers separate copies.
   */
  private function linkRuntime(string $directory): void {
    symlink(realpath(getenv('XPH_RUNTIME_PATH') ?: __DIR__ . '/fixtures/runtime.php'), $directory . '/runtime.php');
  }
}
