<?php

declare(strict_types=1);

require __DIR__ . '/vendor/autoload.php';
require __DIR__ . '/../packages/xph/runtime/runtime.php';

use Illuminate\Container\Container;
use Illuminate\Events\Dispatcher;
use Illuminate\Filesystem\Filesystem;
use Illuminate\View\Compilers\BladeCompiler;
use Illuminate\View\Engines\CompilerEngine;
use Illuminate\View\Engines\EngineResolver;
use Illuminate\View\Factory;
use Illuminate\View\FileViewFinder;
use Twig\Environment;
use Twig\Loader\FilesystemLoader;
use Twig\Source;

[$script, $directory, $ssr, $iterations, $samples, $renders] = $argv;
$files = new Filesystem();
$compiler = new BladeCompiler($files, $directory . '/cache');
$files->makeDirectory($directory . '/cache');
$resolver = new EngineResolver();
$resolver->register('blade', fn() => new CompilerEngine($compiler, $files));
$container = new Container();
$factory = new Factory($resolver, new FileViewFinder($files, [$directory]), new Dispatcher($container));
$factory->setContainer($container);
$factory->share('__env', $factory);
$twig = new Environment(new FilesystemLoader($directory), [
  'cache' => $directory . '/twig-cache',
  'auto_reload' => false,
  'autoescape' => 'html',
]);
\Xph\configure($directory, false);
$fixtures = json_decode(file_get_contents($directory . '/fixtures.json'), true, 512, JSON_THROW_ON_ERROR);

// Laravel's default root view, as inertia-laravel's @inertiaHead and @inertia directives render it.
file_put_contents($directory . '/inertia-root.blade.php', '<!DOCTYPE html><html><head><meta charset="utf-8">{!! implode("\n", $ssr[\'head\']) !!}</head><body>{!! $ssr[\'body\'] !!}</body></html>');
// One kept-alive connection to the SSR server, as an HTTP client reuses across requests.
$http = curl_init($ssr . '/render');
curl_setopt_array($http, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json'],
]);

/** inertia-laravel's HttpGateway: post the page to the SSR server and render the root view. */
function inertia(\CurlHandle $http, Factory $factory, string $name, array $data): string {
  $page = ['component' => $name, 'props' => $data, 'url' => '/', 'version' => '', 'encryptHistory' => false, 'clearHistory' => false];
  curl_setopt($http, CURLOPT_POSTFIELDS, json_encode($page, JSON_THROW_ON_ERROR));
  $response = curl_exec($http);
  if ($response === false || curl_getinfo($http, CURLINFO_RESPONSE_CODE) !== 200) {
    throw new RuntimeException('Inertia SSR failed: ' . curl_error($http));
  }
  $ssr = json_decode($response, true, 512, JSON_THROW_ON_ERROR);
  return $factory->make('inertia-root', ['ssr' => $ssr])->render();
}

/** The page inside Inertia's root element, with React's apostrophe entity as PHP writes it. */
function inertiaApp(string $document): string {
  $open = '<div data-server-rendered="true" id="app">';
  $start = strpos($document, $open);
  if ($start === false) throw new RuntimeException('Inertia rendered no page');
  $start += strlen($open);
  return str_replace('&#x27;', '&#039;', substr($document, $start, strrpos($document, '</div>') - $start));
}

function measure(callable $operation, int $count): float {
  $start = hrtime(true);
  for ($i = 0; $i < $count; $i++) $operation();
  return (hrtime(true) - $start) / $count / 1000;
}

$results = [];
foreach ($fixtures as $fixture) {
  $name = $fixture['name'];
  $data = $fixture['data'];
  $renderers = [
    'xph' => fn() => \Xph\render($name, $data),
    'blade' => fn() => $factory->make($name, $data)->render(),
    'twig' => fn() => $twig->render($name . '.html.twig', $data),
    'inertia' => fn() => inertia($http, $factory, $name, $data),
  ];
  $expected = trim($renderers['blade']());
  $inertiaHTML = inertiaApp($renderers['inertia']());
  // xph may preserve one newline after its frontmatter; ignore only outer whitespace.
  foreach ($renderers as $engine => $render) {
    if ($engine === 'inertia') continue;
    $actual = trim($render());
    if ($expected !== $actual) {
      throw new RuntimeException('Output mismatch: ' . $name . ' (' . $engine . ')' . "\nBlade: " . $expected . "\nActual: " . $actual);
    }
  }
  $twigSource = new Source($fixture['twig'], $name . '.html.twig');
  $compilers = [
    'blade' => fn() => $compiler->compileString($fixture['blade']),
    'twig' => fn() => $twig->compileSource($twigSource),
  ];
  for ($i = 0; $i < 10; $i++) {
    foreach ($compilers as $operation) $operation();
    foreach ($renderers as $operation) $operation();
  }
  $row = ['bytes' => strlen($expected), 'expected' => $expected, 'html' => ['inertia' => $inertiaHTML], 'compile' => ['blade' => [], 'twig' => []], 'render' => ['xph' => [], 'blade' => [], 'twig' => [], 'inertia' => []]];
  for ($sample = 0; $sample < (int) $samples; $sample++) {
    // Rotate engines between batches to reduce systematic ordering bias.
    foreach (['compile' => $compilers, 'render' => $renderers] as $stage => $operations) {
      $engines = array_keys($operations);
      $offset = $sample % count($engines);
      $order = array_merge(array_slice($engines, $offset), array_slice($engines, 0, $offset));
      foreach ($order as $engine) {
        $row[$stage][$engine][] = measure($operations[$engine], (int) ($stage === 'compile' ? $iterations : $renders));
      }
    }
  }
  $results[$name] = $row;
}
echo json_encode([
  'environment' => [
    'php' => PHP_VERSION,
    'blade' => \Composer\InstalledVersions::getPrettyVersion('illuminate/view'),
    'twig' => \Composer\InstalledVersions::getPrettyVersion('twig/twig'),
    'os' => PHP_OS_FAMILY,
    'opcache.enable_cli' => ini_get('opcache.enable_cli'),
    'opcache.active' => function_exists('opcache_get_status') && opcache_get_status(false) !== false,
    'opcache.file_update_protection' => ini_get('opcache.file_update_protection'),
    'jit' => ini_get('opcache.jit'),
  ],
  'results' => $results,
], JSON_THROW_ON_ERROR);
