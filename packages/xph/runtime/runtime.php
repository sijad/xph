<?php

declare(strict_types=1);

namespace Xph;

// Imported, so that PHP compiles the calls directly rather than looking in this namespace first.
use function array_values, htmlspecialchars, is_array, is_bool, is_callable, is_float, is_int, is_scalar, is_string;

/** JavaScript's undefined. It has no keys, so generated `$value['key'] ?? \Xph\get(...)` falls back to get(). */
final class Undefined implements \ArrayAccess {
  private static ?self $instance = null;
  private function __construct() {
  }
  private function __clone() {
  }
  public static function value(): self {
    return self::$instance ??= new self();
  }
  public function offsetExists(mixed $offset): bool {
    return false;
  }
  public function offsetGet(mixed $offset): mixed {
    throw new \InvalidArgumentException('Property access on a nullish value');
  }
  public function offsetSet(mixed $offset, mixed $value): void {
    throw new \LogicException('undefined is read-only');
  }
  public function offsetUnset(mixed $offset): void {
    throw new \LogicException('undefined is read-only');
  }
}

/** Activate a build, replacing the current manifest and clearing its caches. */
function configure(string $directory, bool $diagnostics = false): void {
  $path = $directory . '/manifest.php';
  if (!is_file($path)) throw new \RuntimeException('Unable to read xph manifest: ' . $path);
  $manifest = require $path;
  $data = $manifest['components'];
  $assets = $manifest['assets'];
  if (isset($manifest['assetTable'])) {
    foreach ($assets as $id => $references) {
      $assets[$id] = array_map(static fn ($index) => $manifest['assetTable'][$index], $references);
    }
  }
  enableRuntimeDiagnostics($diagnostics);
  $GLOBALS['xph_manifest'] = $data;
  $GLOBALS['xph_directory'] = $directory;
  $GLOBALS['xph_closures'] = [];
  $GLOBALS['xph_assets'] = $assets;
}

/** Enable private source-location metadata explicitly; disabled until requested. */
function enableRuntimeDiagnostics(bool $enabled = true): void {
  $GLOBALS['xph_diagnostics'] = $enabled;
  if (!$enabled) unset($GLOBALS['xph_runtime_errors']);
}

function runtimeDiagnosticsEnabled(): bool {
  return $GLOBALS['xph_diagnostics'] ?? false;
}

/** Exception metadata is opt-in: never print paths, source, messages or traces to the response. */
function runtimeDiagnostics(\Throwable $error): array {
  if (!runtimeDiagnosticsEnabled()) return [];
  $frames = [];
  do {
    foreach (runtimeErrors()[$error] ?? [] as $frame) $frames[] = $frame;
    $error = $error->getPrevious();
  } while ($error !== null);
  return $frames;
}

/** Developer-facing logging helper. Call explicitly; never send its output to untrusted clients. */
function formatRuntimeError(\Throwable $error): string {
  $text = get_class($error) . ': ' . $error->getMessage();
  foreach (runtimeDiagnostics($error) as $frame) {
    $text .= "\nComponent: " . $frame['component'];
    if (isset($frame['location']['line'], $frame['location']['column'])) {
      $text .= "\nLocation: " . $frame['location']['line'] . ':' . $frame['location']['column'];
    }
    if (isset($frame['origin'])) {
      $text .= "\nPHP origin: " . $frame['origin']['line'] . ':' . $frame['origin']['column'];
    }
  }
  return $text;
}

/** @internal Weak keys do not retain exceptions between requests in long-running workers. */
function runtimeErrors(): \WeakMap {
  return $GLOBALS['xph_runtime_errors'] ??= new \WeakMap();
}

/** @internal Attach context without replacing the original throwable or its causal chain. */
function recordRuntimeError(\Throwable $error, string $component, array $location, ?array $origin = null): void {
  if (!runtimeDiagnosticsEnabled()) return;
  $errors = runtimeErrors();
  $frames = $errors[$error] ?? [];
  $expand = static fn(array $range): array => count($range) === 4 ? [
    'start' => $range[0],
    'end' => $range[1],
    'line' => $range[2],
    'column' => $range[3]
  ] : [];
  $frame = ['component' => $component, 'location' => $expand($location)];
  if ($origin !== null) $frame['origin'] = $expand($origin);
  $frames[] = $frame;
  $errors[$error] = $frames;
}

function escape(mixed $value): string {
  if (is_string($value)) return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
  if (is_int($value) || is_float($value)) return numberText($value);
  if ($value === null || $value === Undefined::value() || is_bool($value)) return '';
  if (!is_scalar($value)) throw new \InvalidArgumentException('Only scalar values can be escaped');
  return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** JavaScript scalar number formatting using PHP's shortest round-trip JSON representation. */
function numberText(int|float $value): string {
  if (is_int($value)) {
    // Up to 2^53, where JavaScript numbers are exact, digits need no formatting.
    if ($value <= 9007199254740992 && $value >= -9007199254740992) return (string) $value;
    $value = (float) $value;
  }
  if (is_nan($value)) return 'NaN';
  if (is_infinite($value)) return $value < 0 ? '-Infinity' : 'Infinity';
  if ($value == 0) return '0';
  $precision = ini_get('serialize_precision');
  if ($precision === '-1') {
    $text = strtolower(json_encode($value, JSON_THROW_ON_ERROR));
  } else {
    try {
      ini_set('serialize_precision', '-1');
      $text = strtolower(json_encode($value, JSON_THROW_ON_ERROR));
    } finally {
      ini_set('serialize_precision', $precision);
    }
  }
  if (!str_contains($text, 'e')) return $text;
  [$mantissa, $power] = explode('e', $text);
  $exponent = (int) $power;
  $negative = str_starts_with($mantissa, '-');
  $mantissa = ltrim($mantissa, '-');
  if (abs($value) >= 1e-6 && abs($value) < 1e21) {
    $point = strpos($mantissa, '.');
    if ($point === false) $point = strlen($mantissa);
    $digits = str_replace('.', '', $mantissa);
    $at = $point + $exponent;
    if ($at <= 0) $text = '0.' . str_repeat('0', -$at) . $digits;
    elseif ($at >= strlen($digits)) $text = $digits . str_repeat('0', $at - strlen($digits));
    else $text = substr($digits, 0, $at) . '.' . substr($digits, $at);
    if (str_contains($text, '.')) $text = rtrim(rtrim($text, '0'), '.');
    return ($negative ? '-' : '') . $text;
  }
  if (str_ends_with($mantissa, '.0')) $mantissa = substr($mantissa, 0, -2);
  return ($negative ? '-' : '') . $mantissa . 'e' . ($exponent >= 0 ? '+' : '') . $exponent;
}

/**
 * @internal How many fields of a value its shape declares, at any depth, or -1 when the value does
 * not have the shape. A union takes the alternative that declares the most, so that no field is
 * lost to a smaller one.
 */
function fitShape(string|array $shape, mixed $value): int {
  if ($value === Undefined::value()) $value = null;
  $object = is_array($value) && ($value === [] || !array_is_list($value));
  $total = 0;
  switch (is_string($shape) ? $shape : $shape[0]) {
    case 's': return is_string($value) ? 0 : -1;
    case 'n': return is_int($value) || is_float($value) ? 0 : -1;
    case 'b': return is_bool($value) ? 0 : -1;
    case 'v': return is_scalar($value) ? 0 : -1;
    case 'z': return $value === null ? 0 : -1;
    case 'd': return is_string($value) || $value instanceof \DateTimeInterface ? 0 : -1;
    case 'e': return in_array($value, $shape[1], true) ? 0 : -1;
    case 'o': return $value === null ? 0 : fitShape($shape[1], $value);
    case 'a':
    case 'm':
      if ($shape[0] === 'a' ? !is_array($value) || !array_is_list($value) : !$object) return -1;
      foreach ($value as $item) {
        $count = fitShape($shape[1], $item);
        if ($count < 0) return -1;
        $total += $count + ($shape[0] === 'm' ? 1 : 0);
      }
      return $total;
    case 'r':
      if (!$object) return -1;
      foreach ($shape[1] as [$key, $of, $omit]) {
        $has = array_key_exists($key, $value);
        $item = $value[$key] ?? null;
        unset($value[$key]);
        if ($omit && ($item === null || $item === Undefined::value())) continue;
        $count = fitShape($of, $item);
        if ($count < 0) return -1;
        $total += $count + ($has ? 1 : 0);
      }
      if ($shape[2] !== null) foreach ($value as $item) {
        $count = fitShape($shape[2], $item);
        if ($count < 0) return -1;
        $total += $count + 1;
      }
      return $total;
    case 'u':
      $most = -1;
      foreach ($shape[2] as [$tag, $of]) {
        if ($tag === null || ($object && ($value[$shape[1]] ?? null) === $tag)) $most = max($most, fitShape($of, $value));
      }
      return $most;
  }
  return -1;
}

/**
 * The JSON text of an island's data, holding only what its shape declares: nothing else may
 * reach the browser.
 */
function publicJson(string|array $shape, mixed $value): string {
  if ($value === null || $value === Undefined::value()) return 'null';
  $kind = is_string($shape) ? $shape : $shape[0];
  $mismatch = 'JSON data does not match its type';
  $text = static fn (string $text): string => json_encode(
    $text,
    JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS | JSON_INVALID_UTF8_SUBSTITUTE,
  );
  if ($kind === 'd' && $value instanceof \DateTimeInterface) {
    $date = \DateTimeImmutable::createFromInterface($value)->setTimezone(new \DateTimeZone('UTC'));
    $year = (int) $date->format('Y');
    // JavaScript reads other years only with a sign and six digits.
    $year = $year < 0 || $year > 9999 ? sprintf('%s%06d', $year < 0 ? '-' : '+', abs($year)) : sprintf('%04d', $year);
    return $text($year . $date->format('-m-d\TH:i:s.v\Z'));
  }
  if (is_string($shape) || $kind === 'e') {
    if (is_string($value)) return $text($value);
    if (is_bool($value)) return $value ? 'true' : 'false';
    // JavaScript reads `1e999` as Infinity, which JSON has no name for.
    if (is_float($value) && is_infinite($value)) return $value > 0 ? '1e999' : '-1e999';
    if (is_int($value) || is_float($value)) return is_nan($value) ? 'null' : numberText($value);
    throw new \InvalidArgumentException($mismatch);
  }
  if ($kind === 'o') return publicJson($shape[1], $value);
  if ($kind === 'u') {
    $best = null;
    $most = -1;
    foreach ($shape[2] as [$tag, $of]) {
      if ($tag === null) {
        $count = fitShape($of, $value);
        if ($count > $most) [$best, $most] = [$of, $count];
      } elseif (is_array($value) && ($value[$shape[1]] ?? null) === $tag) {
        $fields = substr(publicJson($of, $value), 1);
        return '{' . $text($shape[1]) . ':' . $text($tag) . ($fields === '}' ? '' : ',') . $fields;
      }
    }
    if ($best !== null) return publicJson($best, $value);
    throw new \InvalidArgumentException($mismatch);
  }
  if (!is_array($value)) throw new \InvalidArgumentException($mismatch);
  $items = [];
  if ($kind === 'a') {
    foreach ($value as $item) $items[] = publicJson($shape[1], $item);
    return '[' . implode(',', $items) . ']';
  }
  $extra = $shape[1];
  if ($kind === 'r') {
    foreach ($shape[1] as [$key, $of, $omit]) {
      $item = $value[$key] ?? null;
      unset($value[$key]);
      if ($omit && ($item === null || $item === Undefined::value())) continue;
      $items[] = $text((string) $key) . ':' . publicJson($of, $item);
    }
    $extra = $shape[2];
  }
  if ($extra !== null) {
    foreach ($value as $key => $item) $items[] = $text((string) $key) . ':' . publicJson($extra, $item);
  }
  return '{' . implode(',', $items) . '}';
}

function raw(mixed $value): string {
  if ($value === null || $value === Undefined::value()) return '';
  if (is_int($value) || is_float($value)) return numberText($value);
  return (string) $value;
}

/** Validate a URL before HTML encoding; encoding is not URL validation. */
function safeUrl(string $value, string $name, string $tag): void {
  // Most URLs in a page are relative: without a colon there is no scheme to check.
  if (!str_contains($value, ':')) return;
  // The URL parser removes ASCII tabs/newlines and trims leading/trailing C0 controls.
  $url = trim(str_replace(["\t", "\r", "\n"], '', $value), "\x00..\x20");
  if (!preg_match('/^([a-z][a-z0-9+.-]*):/i', $url, $match)) return;
  $scheme = strtolower($match[1]);
  if (
    $scheme === 'data' && $tag === 'img' && $name === 'src' &&
    preg_match('~^data:image/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,[a-z0-9+/=\s]*$~iD', $url)
  ) return;
  if (in_array($scheme, ['javascript', 'vbscript', 'data'], true)) {
    throw new \InvalidArgumentException('Unsafe URL scheme in ' . $name);
  }
}

function attribute(string $name, mixed $value, string $tag = ''): string {
  $lower = strtolower($name);
  if (!preg_match(ATTRIBUTE_NAME, $name) || str_starts_with($lower, 'on') || $lower === 'srcdoc') {
    throw new \InvalidArgumentException('Unsupported HTML attribute: ' . $name);
  }
  return attributeValue($name, $value, attributeKind($lower, $tag), $tag);
}

/** @internal Attribute serialization modes, mirrored by AttributeKind in static-html.ts. */
const ATTRIBUTE_TEXT = 0;
const ATTRIBUTE_BOOLEAN = 1;
const ATTRIBUTE_OPTIONAL = 2;
const ATTRIBUTE_URL = 3;
const ATTRIBUTE_URL_LIST = 4;
const ATTRIBUTE_STYLE = 5;
const ATTRIBUTE_ANIMATION = 6;

/** @internal Names as written in HTML, including Alpine's, such as `@click.prevent`. */
const ATTRIBUTE_NAME = '/^[a-zA-Z_@:][\w:.@%-]*$/D';

/** @internal Classify a validated, lowercase attribute name. */
function attributeKind(string $lower, string $tag): int {
  return match (true) {
    $lower === 'style' => ATTRIBUTE_STYLE,
    in_array($lower, [
      'href',
      'src',
      'action',
      'formaction',
      'poster',
      'data',
      'background',
      'cite',
      'longdesc',
      'manifest',
      'codebase',
      'profile',
      'xlink:href'
    ], true) => ATTRIBUTE_URL,
    in_array($lower, ['srcset', 'imagesrcset', 'ping', 'archive'], true) => ATTRIBUTE_URL_LIST,
    in_array($lower, ['to', 'from', 'by', 'values'], true) => ATTRIBUTE_ANIMATION,
    // Custom elements define what their attributes mean, except for the browser's own `popover`.
    str_contains($tag, '-') && $lower !== 'popover' => ATTRIBUTE_TEXT,
    in_array($lower, ['hidden', 'download', 'popover'], true) => ATTRIBUTE_OPTIONAL,
    in_array($lower, [
      'allowfullscreen',
      'async',
      'autofocus',
      'autoplay',
      'checked',
      'controls',
      'default',
      'defer',
      'disabled',
      'disablepictureinpicture',
      'disableremoteplayback',
      'formnovalidate',
      'inert',
      'ismap',
      'itemscope',
      'loop',
      'multiple',
      'muted',
      'nomodule',
      'novalidate',
      'open',
      'playsinline',
      'readonly',
      'required',
      'reversed',
      'scoped',
      'seamless',
      'selected'
    ], true) => ATTRIBUTE_BOOLEAN,
    default => ATTRIBUTE_TEXT
  };
}

/** Serialize CSS objects without adding units to numeric values. */
function styleString(array $styles): string {
  $out = [];
  foreach ($styles as $key => $value) {
    if ($value === null || $value === Undefined::value() || (is_string($value) && trim($value) === '')) continue;
    if (!is_string($key) || (!is_string($value) && !is_int($value) && !is_float($value))) {
      throw new \InvalidArgumentException('Style properties require strings or numbers');
    }
    $name = str_starts_with($key, '--') ? $key : preg_replace_callback('/[A-Z]/', static fn($match) => '-' . strtolower($match[0]), $key);
    $out[] = $name . ':' . (is_string($value) ? $value : numberText($value));
  }
  return implode(';', $out);
}

/** @internal Serialize a compiler-validated name; $kind is one of the ATTRIBUTE_* modes. */
function attributeValue(string $name, mixed $value, int $kind, string $tag = '', bool $spread = false): string {
  // Common URLs need no scheme check: paths, fragments, queries, and http(s) links.
  if (
    $kind === ATTRIBUTE_URL && is_string($value) && $value !== '' &&
    (str_contains('/#?.', $value[0]) || strncasecmp($value, 'https://', 8) === 0 || strncasecmp($value, 'http://', 7) === 0)
  ) return ' ' . $name . '="' . htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '"';
  if ($kind === ATTRIBUTE_STYLE && is_array($value)) $value = styleString($value);
  if (($kind === ATTRIBUTE_TEXT || $kind === ATTRIBUTE_OPTIONAL) && is_string($value)) {
    return ' ' . $name . '="' . htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '"';
  }
  if ($value === null || $value === Undefined::value()) return '';
  if (!is_scalar($value)) throw new \InvalidArgumentException($spread ? 'Spread attributes require scalar values' : 'HTML attributes require scalar values');
  if ($kind === ATTRIBUTE_URL) {
    safeUrl((string) $value, strtolower($name), strtolower($tag));
  } elseif ($kind === ATTRIBUTE_URL_LIST) {
    // List attributes cannot use data URLs (commas are also candidate separators).
    $lower = strtolower($name);
    $tag = strtolower($tag);
    foreach (preg_split('/[\s,]+/', (string) $value, -1, PREG_SPLIT_NO_EMPTY) as $url) safeUrl($url, $lower, $tag);
  } elseif ($kind === ATTRIBUTE_ANIMATION && in_array(strtolower($tag), ['set', 'animate'], true)) {
    // These set another attribute, which may be a URL.
    foreach (explode(';', (string) $value) as $url) safeUrl($url, strtolower($name), strtolower($tag));
  }
  if ($kind === ATTRIBUTE_BOOLEAN) return truthy($value) ? ' ' . $name : '';
  if (is_bool($value)) {
    if ($kind === ATTRIBUTE_OPTIONAL) return $value ? ' ' . $name : '';
    $value = $value ? 'true' : 'false';
  }
  return ' ' . $name . '="' . escape($value) . '"';
}

function get(mixed $base, string|int|float $key, bool $optional = false): mixed {
  // isset() is cheaper than array_key_exists(); only missing or null values take the slow path.
  if (is_array($base) && is_string($key)) return $base[$key] ?? (array_key_exists($key, $base) ? null : Undefined::value());
  if ($base === null || $base === Undefined::value()) {
    if ($optional) return Undefined::value();
    throw new \InvalidArgumentException('Property access on a nullish value');
  }
  if (is_float($key) && (!is_finite($key) || floor($key) !== $key)) return Undefined::value();
  if (is_float($key)) $key = (int) $key;
  return array_key_exists($key, $base) ? $base[$key] : Undefined::value();
}

function nullish(mixed $value, callable $fallback): mixed {
  return $value === null || $value === Undefined::value() ? $fallback() : $value;
}

function length(mixed $value): mixed {
  return $value === null || $value === Undefined::value() ? Undefined::value() : count($value);
}

function divide(int|float $a, int|float $b): float {
  return fdiv((float) $a, (float) $b);
}

/** `===` on scalars. `null` and `undefined` are both "no value", as on the Rust target. */
function strictEqual(mixed $a, mixed $b): bool {
  if ((is_int($a) || is_float($a)) && (is_int($b) || is_float($b))) return (float) $a === (float) $b;
  return ($a === Undefined::value() ? null : $a) === ($b === Undefined::value() ? null : $b);
}

/** @param array<string,mixed> $props */
function render(string $component, array $props = [], callable|array|null $slot = null): string {
  $entry = $GLOBALS['xph_manifest'][$component] ?? null;
  if ($entry === null) throw new \InvalidArgumentException('Unknown xph component: ' . $component);
  if ($entry['renderless'] ?? false) return '';
  if ($entry['shared'] ?? false) throw new \InvalidArgumentException($component . ' is shared server code, which renders nothing.');
  $closure = $GLOBALS['xph_closures'][$component] ??= require $GLOBALS['xph_directory'] . '/' . $entry['file'];
  return $closure($props, $slot);
}

/** What the server block of shared server code returns. */
function shared(string $id, array $props): array {
  $closure = $GLOBALS['xph_closures'][$id] ??= require $GLOBALS['xph_directory'] . '/' . $GLOBALS['xph_manifest'][$id]['file'];
  return $closure($props);
}

/** An independent, non-consuming collection of dependency assets. */
final class AssetCollection {
  private array $records = [];
  private array $urls = [];

  public function prepare(string ...$components): void {
    $records = $this->records;
    $urls = $this->urls;
    foreach ($components as $component) {
      foreach (assets($component) as $asset) {
        if (isset($urls[$asset['url']])) continue;
        $urls[$asset['url']] = true;
        $records[] = $asset;
      }
    }
    $this->records = $records;
    $this->urls = $urls;
  }

  /** @return list<array{type: string, url: string}> */
  public function all(): array {
    return $this->records;
  }
}

final class Renderer {
  private AssetCollection $assets;
  private array $emitted = [];
  private bool $stylesClosed = false;

  public function __construct(array $components = []) {
    $this->assets = new AssetCollection();
    $this->prepare(...$components);
  }

  public function prepare(string ...$components): void {
    $next = clone $this->assets;
    $next->prepare(...$components);
    if ($this->stylesClosed) {
      foreach ($next->all() as $asset) {
        if ($asset['type'] === 'css' && !isset($this->emitted[$asset['url']])) {
          throw new \LogicException('Cannot prepare new CSS after styles() has been called. Prepare components before emitting styles.');
        }
      }
    }
    $this->assets = $next;
  }

  public function render(string $component, array $props = [], callable|array|null $slot = null): string {
    $this->prepare($component);
    return render($component, $props, $slot);
  }

  public function styles(): string {
    $tags = $this->tags('css');
    $this->stylesClosed = true;
    return $tags;
  }

  public function scripts(): string {
    return $this->tags('js');
  }

  private function tags(string $type): string {
    $tags = '';
    $emitted = $this->emitted;
    foreach ($this->assets->all() as $asset) {
      if ($asset['type'] !== $type || isset($emitted[$asset['url']])) continue;
      $url = attribute($type === 'css' ? 'href' : 'src', $asset['url'], $type === 'css' ? 'link' : 'script');
      $tags .= $type === 'css' ? '<link rel="stylesheet"' . $url . '>' : '<script type="module"' . $url . '></script>';
      $emitted[$asset['url']] = true;
    }
    $this->emitted = $emitted;
    return $tags;
  }
}

function renderer(array $components = []): Renderer {
  return new Renderer($components);
}

/** Render supplied slot content, forwarding positional values to callback slots. */
function renderSlot(callable|array|null $slots, string $name, array|Undefined $args = []): string {
  $slot = is_array($slots) && !is_callable($slots)
    ? ($slots[$name] ?? null)
    : ($name === 'default' ? $slots : null);
  return $slot === null ? '' : $slot(...($args instanceof Undefined ? [] : array_values($args)));
}

/** @return list<array{type: string, url: string}> */
function assets(string $component): array {
  return $GLOBALS['xph_assets'][$component] ?? throw new \InvalidArgumentException('Unknown xph component: ' . $component);
}

function elementName(mixed $value): string {
  if (!is_string($value) || !preg_match('/^[a-zA-Z][a-zA-Z0-9:._-]*$/D', $value)) {
    throw new \InvalidArgumentException('Invalid dynamic element name.');
  }
  if (in_array(strtolower($value), ['script', 'style', 'base', 'meta', 'object', 'embed', 'iframe', 'xmp', 'plaintext', 'noscript', 'noembed', 'noframes'], true)) {
    throw new \InvalidArgumentException('Unsafe dynamic element name.');
  }
  return $value;
}

/**
 * A spread object in the order the Rust target serializes it: declared keys first, in
 * declaration order, then the other keys (such as a forwarded scope attribute). Null and
 * undefined are an empty array: spreading them adds nothing.
 * @param list<string> $keys
 */
function ordered(mixed $value, array $keys): mixed {
  if ($value === null || $value === Undefined::value()) return [];
  if (!is_array($value)) return $value;
  $out = [];
  foreach ($keys as $key) if (array_key_exists($key, $value)) $out[$key] = $value[$key];
  return $out + $value;
}

/** Merge attribute groups in source order, with the last value winning. */
function mergeProps(array ...$groups): array {
  return array_replace([], ...$groups);
}

/** JavaScript truthiness, including truthy "0" strings and empty objects/arrays. */
function truthy(mixed $value): bool {
  if ($value === null || $value === Undefined::value() || $value === false) return false;
  if (is_string($value)) return $value !== '';
  if (is_int($value) || is_float($value)) return $value != 0 && !is_nan((float) $value);
  return true;
}

/** JavaScript `**`: NaN when the exponent is NaN, or when the base is ±1 and the exponent is infinite, where PHP gives 1. */
function pow(int|float $base, int|float $exponent): int|float {
  if (is_nan((float) $exponent) || (abs($base) == 1 && is_infinite((float) $exponent))) return NAN;
  return $base ** $exponent;
}

/** Short-circuit logical operators return the selected operand. */
function logicalAnd(mixed $value, callable $right): mixed {
  return truthy($value) ? $right() : $value;
}

function logicalOr(mixed $value, callable $right): mixed {
  return truthy($value) ? $value : $right();
}

/** Flatten class values using clsx semantics. */
function classList(mixed $value, bool $object = false): string {
  if (!truthy($value) || is_bool($value)) return '';
  if (is_string($value)) return $value;
  if (is_int($value) || is_float($value)) return numberText($value);
  if (!is_array($value)) return '';
  $classes = [];
  $list = !$object;
  $next = 0;
  if ($list) foreach ($value as $key => $_) {
    if ($key === $next++) continue;
    $list = false;
    break;
  }
  foreach ($value as $key => $item) {
    $text = $list ? classList($item) : (truthy($item) ? (string) $key : '');
    if ($text !== '') $classes[] = $text;
  }
  return implode(' ', $classes);
}

/** Merge ordinary props normally and combine class with the class:list directive. */
function classText(mixed $value): mixed {
  return is_bool($value) ? ($value ? 'true' : 'false') : $value;
}

function classProps(array ...$groups): array {
  $props = mergeProps(...$groups);
  $classes = classList([classText($props['class'] ?? null), $props['class:list'] ?? null]);
  unset($props['class:list']);
  $props['class'] = $classes === '' ? null : $classes;
  return $props;
}

/** @internal Normalize class directives and append a scoped class in one merge. */
function scopedClassProps(string $scope, array ...$groups): array {
  $props = mergeProps(...$groups);
  $classes = classList([classText($props['class'] ?? null), $props['class:list'] ?? null, $scope]);
  unset($props['class:list']);
  $props['class'] = $classes === '' ? null : $classes;
  return $props;
}

function attributes(array $props, string $tag = ''): string {
  $out = '';
  foreach ($props as $name => $value) {
    if (!is_string($name) || !preg_match(ATTRIBUTE_NAME, $name) || preg_match('/^on/i', $name) || $name === 'slot') {
      throw new \InvalidArgumentException('Unsupported spread attribute');
    }
    $lower = strtolower($name);
    // Preserve the generic attribute error and scalar-error precedence for srcdoc.
    if ($lower === 'srcdoc') {
      if (!is_scalar($value) && $value !== null && $value !== Undefined::value()) {
        throw new \InvalidArgumentException('Spread attributes require scalar values');
      }
      throw new \InvalidArgumentException('Unsupported HTML attribute: ' . $name);
    }
    $out .= attributeValue($name, $value, attributeKind($lower, $tag), $tag, true);
  }
  return $out;
}
