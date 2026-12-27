<?php

namespace Xph\Laravel\Tests;

use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Facades\Vite;
use Orchestra\Testbench\TestCase;
use PHPUnit\Framework\Attributes\TestWith;
use Xph\Laravel\Renderer;

/** The npm package's helpers, which the Rust and Go tests in helpers/ render too. */
class HelpersTest extends TestCase {
  #[TestWith([null, 'http://localhost'])]
  #[TestWith(['https://cdn.example.com/', 'https://cdn.example.com'])]
  public function test_helpers_match_the_other_targets(?string $assetUrl, string $assetRoot): void {
    config(['app.key' => str_repeat('a', 32)]);
    URL::useAssetOrigin($assetUrl);
    $this->app->useLangPath(__DIR__ . '/helpers/lang');
    $this->app->usePublicPath(__DIR__ . '/helpers/public');
    Route::middleware('web')->get('/', function () {
      app()->setLocale('es');
      Vite::useCspNonce('abc');
      return (new Renderer(__DIR__ . '/helpers/php/build'))->render('Page', []);
    });

    $body = $this->get('/')->assertOk()->getContent();
    $this->assertSame(1, preg_match('/data-token="(\w+)"/', $body, $token));
    [$html, $assets] = explode('<hr>', $body, 2);
    $expected = strtr(file_get_contents(__DIR__ . '/helpers/expected.html'), [
      'TOKEN' => $token[1],
      'ROOT' => 'http://localhost',
      'ASSETS' => $assetRoot,
    ]);
    $this->assertSame(trim($expected), trim($html));
    foreach (['data-nonce="abc"', '/build/assets/app-1.css', '/build/assets/app-2.js', ' nonce="abc"'] as $part)
      $this->assertStringContainsString($part, $assets);
  }
}
