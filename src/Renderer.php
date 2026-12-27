<?php

namespace Xph\Laravel;

use RuntimeException;

class Renderer {
  private bool $loaded = false;
  private array $assets = [];
  private array $emitted = [];
  public bool $streaming = false;

  public function __construct(
    private readonly string $directory,
    private readonly bool $diagnostics = false,
    private readonly string $componentPrefix = '',
  ) {
  }

  public function reset(): void {
    $this->loaded = false;
    $this->assets = $this->emitted = [];
    $this->streaming = false;
  }

  public function render(string $component, array $props = []): string {
    $prefix = trim($this->componentPrefix, '/');
    $component = $prefix === '' ? $component : $prefix . '/' . $component;
    if (!$this->loaded) {
      foreach (['xph.php', 'runtime.php', 'manifest.php'] as $file) {
        if (is_file($this->directory . '/' . $file)) continue;
        throw new RuntimeException('Missing xph build in ' . $this->directory . '. Run xph build first.');
      }
      $this->activate();
      $this->loaded = true;
    }
    foreach (\Xph\assets($component) as $asset) {
      $this->assets[$asset['url']] = $asset;
    }
    $html = \Xph\render($component, $props);
    return $this->streaming ? $this->tags() . $html : $html;
  }

  private function activate(): void {
    // The entrypoint configures without diagnostics, which forgets the source locations of earlier errors.
    $errors = $this->diagnostics ? $GLOBALS['xph_runtime_errors'] ?? null : null;
    if ($this->usesAnotherRuntime()) {
      $this->invalidateDevelopmentBuild();
      \Xph\configure($this->directory, $this->diagnostics);
    } else {
      // Not require_once: this activates the build, and those of xph dev also drop their files from
      // OPcache here, which has to happen on every request, also in long-running workers.
      require $this->directory . '/xph.php';
      \Xph\enableRuntimeDiagnostics($this->diagnostics);
    }
    if ($errors !== null) $GLOBALS['xph_runtime_errors'] = $errors;
  }

  /**
   * Whether this process already runs the runtime of another build. PHP cannot declare its functions
   * twice, so this build's xph.php, which loads its own copy, would be a fatal error.
   */
  private function usesAnotherRuntime(): bool {
    if (!function_exists('Xph\\configure')) return false;
    $loaded = (new \ReflectionFunction('Xph\\configure'))->getFileName();
    return realpath($loaded) !== realpath($this->directory . '/runtime.php');
  }

  /** Do what the xph.php of an xph dev build does before loading its runtime. */
  private function invalidateDevelopmentBuild(): void {
    if (!function_exists('opcache_invalidate')) return;
    // Deployed builds leave this to OPcache.
    if (!str_contains((string) file_get_contents($this->directory . '/xph.php'), 'opcache_invalidate')) return;
    // Hosts can restrict the function, which then warns.
    @opcache_invalidate($this->directory . '/manifest.php', true);
    $manifest = require $this->directory . '/manifest.php';
    foreach ($manifest['components'] as $component) {
      @opcache_invalidate($this->directory . '/' . $component['file'], true);
    }
  }

  private function tags(?string $type = null): string {
    $html = '';
    foreach ($this->assets as $url => $asset) {
      if (isset($this->emitted[$url]) || ($type !== null && $asset['type'] !== $type)) continue;
      $this->emitted[$url] = true;
      $escaped = htmlspecialchars($url, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
      $html .= $asset['type'] === 'css'
        ? '<link rel="stylesheet" href="' . $escaped . '">'
        : '<script type="module" src="' . $escaped . '"></script>';
    }
    return $html;
  }

  public function inject(string $html): string {
    $css = $this->tags('css');
    $js = $this->tags('js');
    $head = strripos($html, '</head>');
    $html = $head === false ? $css . $html : substr_replace($html, $css, $head, 0);
    $body = strripos($html, '</body>');
    return $body === false ? $html . $js : substr_replace($html, $js, $body, 0);
  }
}
