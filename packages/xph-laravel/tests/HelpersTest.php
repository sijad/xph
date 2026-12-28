<?php

namespace Xph\Laravel\Tests;

use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\URL;
use Orchestra\Testbench\TestCase;
use PHPUnit\Framework\Attributes\TestWith;
use Xph\Laravel\Renderer;

/** The npm package's helpers, which the Rust and Go tests in helpers/ render too. */
class HelpersTest extends TestCase {
  private const EVIL = <<<'HTML'
  "'><script>alert(1)</script> &amp; <img src=x onerror=alert(1)>
  HTML;

  #[TestWith([null, 'http://localhost'])]
  #[TestWith(['https://cdn.example.com/', 'https://cdn.example.com'])]
  public function test_helpers_match_the_other_targets(?string $assetUrl, string $assetRoot): void {
    config(['app.key' => str_repeat('a', 32), 'app.name' => 'Acme & <b>"Co"']);
    URL::useAssetOrigin($assetUrl);
    $this->app->useLangPath(__DIR__ . '/helpers/lang');
    Route::middleware('web')->get('/', function () use (&$link) {
      app()->setLocale('es');
      return (new Renderer(__DIR__ . '/helpers/php/build'))->render('Page', ['evil' => self::EVIL, 'link' => $link]);
    });

    $link = 'javascript:alert(1)';
    $body = $this->get('/')->assertOk()->getContent();
    $this->assertSame(1, preg_match('/data-token="(\w+)"/', $body, $token));
    $expected = strtr(file_get_contents(__DIR__ . '/helpers/expected.txt'), [
      'TOKEN' => $token[1],
      'ROOT' => 'http://localhost',
      'ASSETS' => $assetRoot,
    ]);
    $this->assertSame(trim($expected), trim($body));

    $link = 'javascript://%0aalert(1)';
    $this->get('/')->assertServerError()->assertDontSee('alert(1)');
  }

  public function test_the_method_field_needs_no_session(): void {
    $html = (new Renderer(__DIR__ . '/helpers/php/build'))->render('Method');
    $this->assertSame('<input type="hidden" name="_method" value="put">', trim($html));
  }
}
