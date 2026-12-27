import { expect, it } from 'vitest';
import { compile } from './fixtures/php.js';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { attributeKind, staticAttribute } from '../packages/xph/src/static-html.js';

it('keeps specialized attributes equivalent to generic validation for scalars and hostile values', () => {
	const attributes = [
		'title',
		'CLASS',
		'hidden',
		'DISABLED',
		'ARIA-expanded',
		'data-ready',
		'href',
		'xlink:href',
		'src',
		'srcset',
		'ping',
		'draggable',
		'download',
		'popover',
		'x-show',
		'@click.prevent',
		':class',
	];
	const cases = attributes.flatMap((name) =>
		['a', 'img', 'x-tag'].map((tag) => [name, attributeKind(name, tag), tag]),
	);
	const encoded = Buffer.from(JSON.stringify(cases)).toString('base64');
	const values = Buffer.from(
		JSON.stringify([
			'',
			'0',
			'<&"\'',
			null,
			false,
			true,
			0,
			-1,
			1.25,
			1e21,
			'/safe?a=1&b=2',
			'javascript:alert(1)',
			'java\tscript:alert(1)',
			'data:image/png;base64,YQ==',
			'/one.png 1x, javascript:alert(1) 2x',
		]),
	).toString('base64');
	const output = execFileSync(
		'php',
		[
			'-r',
			`
require ${JSON.stringify(resolve('packages/xph/runtime/runtime.php'))};
set_error_handler(static function ($severity, $message) { throw new ErrorException($message, 0, $severity); });
$cases = json_decode(base64_decode('${encoded}'), true);
$values = array_merge(json_decode(base64_decode('${values}'), true), [INF, NAN, "\\xff", \\Xph\\Undefined::value(), [], new stdClass()]);
$serialize = static function ($operation) {
  try { return ['value' => $operation()]; }
  catch (Throwable $error) { return ['error' => get_class($error), 'message' => $error->getMessage()]; }
};
$mismatches = [];
foreach ($cases as [$name, $kind, $tag]) foreach ($values as $index => $value) {
  $generic = $serialize(static fn () => \\Xph\\attribute($name, $value, $tag));
  $special = $serialize(static fn () => \\Xph\\attributeValue($name, $value, $kind, $tag));
  if ($generic !== $special) $mismatches[] = [$name, $tag, $index, $generic, $special];
}
echo json_encode($mismatches, JSON_THROW_ON_ERROR);
`,
		],
		{ encoding: 'utf8' },
	);
	expect(JSON.parse(output)).toEqual([]);
});

it('specializes fixed names and keeps spread attributes on the validated path', async () => {
	const result = await compile(`---
interface Props { value: string; attrs: { title: string } }
---
<input title={props.value} disabled={props.value} aria-label={props.value} href={props.value} srcset={props.value}/><p {...props.attrs}/>`);
	expect(result.diagnostics).toEqual([]);
	const value = "($props['value'] ?? \\Xph\\get($props, 'value', false))";
	for (const [name, kind] of [
		['disabled', 1],
		['href', 3],
		['srcset', 4],
	])
		expect(result.php).toContain(`\\Xph\\attributeValue('${name}', ${value}, ${kind}, 'input')`);
	// String-typed text attributes escape inline and fall back to the helper for other values.
	for (const [name, kind] of [
		['title', 0],
		['aria-label', 0],
	])
		expect(result.php).toContain(
			`(\\is_string($__xph_value = ${value}) ? ' ${name}="' . \\htmlspecialchars($__xph_value, \\ENT_QUOTES | \\ENT_SUBSTITUTE, 'UTF-8') . '"' : \\Xph\\attributeValue('${name}', $__xph_value, ${kind}, 'input'))`,
		);
	expect(result.php).toContain('\\Xph\\attributes(');
});

it('preserves spread validation errors and attribute serialization', () => {
	const output = execFileSync(
		'php',
		[
			'-r',
			`
require ${JSON.stringify(resolve('packages/xph/runtime/runtime.php'))};
$values = ['<&', null, false, true, 0, 1.5, [], new stdClass(), \\Xph\\Undefined::value(), 'javascript:alert(1)', 'data:image/png;base64,YQ=='];
$mismatches = [];
foreach (['title', 'DISABLED', 'ARIA-label', 'data-ready', 'href', 'src', 'srcset', 'srcdoc', 'SRCDOC'] as $name) {
  foreach ($values as $index => $value) {
    foreach (['img', 'a'] as $tag) {
      $capture = static function ($callback) {
        try { return ['value' => $callback()]; }
        catch (InvalidArgumentException $error) { return ['error' => $error->getMessage()]; }
      };
      $expected = !is_scalar($value) && $value !== null && $value !== \\Xph\\Undefined::value()
        ? ['error' => 'Spread attributes require scalar values']
        : $capture(static fn() => \\Xph\\attribute($name, $value, $tag));
      $actual = $capture(static fn() => \\Xph\\attributes([$name => $value], $tag));
      if ($actual !== $expected) $mismatches[] = [$name, $index, $tag, $expected, $actual];
    }
  }
}
echo json_encode($mismatches, JSON_THROW_ON_ERROR);
`,
		],
		{ encoding: 'utf8' },
	);
	expect(JSON.parse(output)).toEqual([]);
});

it('matches static and runtime style object serialization', () => {
	const styles = {
		backgroundColor: 'red',
		'font-size': '12px',
		'--Accent': 'blue',
		opacity: 0,
		color: null,
		margin: ' ',
		content: '"<&',
	};
	const output = execFileSync(
		'php',
		[
			'-r',
			`require ${JSON.stringify(resolve('packages/xph/runtime/runtime.php'))}; echo \\Xph\\attribute('style', json_decode(base64_decode('${Buffer.from(JSON.stringify(styles)).toString('base64')}'), true));`,
		],
		{ encoding: 'utf8' },
	);
	expect(staticAttribute('style', styles, 'div')).toBe(output);
	expect(output).toBe(
		' style="background-color:red;font-size:12px;--Accent:blue;opacity:0;content:&quot;&lt;&amp;"',
	);
});

it('takes the attributes of Alpine as they are written, as Astro does', async () => {
	const card = await compile(
		'---\nexport interface Props { icon: string }\n---\n<Fragment set:html={props.icon} />',
		{ filename: 'Card.xph', target: 'js' },
	);
	expect(card.diagnostics).toEqual([]);
	const render = async (template: string) => {
		const result = await compile(template, {
			filename: 'Alpine.xph',
			target: 'js',
			components: { Card: { id: 'Card', props: card.props } },
		});
		return { html: result.js?.render, messages: result.diagnostics.map((d) => d.message) };
	};
	const written = `<p @click.prevent="a = 1" :class="{ b }" x-on:click="c">x</p>`;
	for (const template of [written, `{true && ${written}}`, `{[1].map((i) => ${written})}`]) {
		const { html, messages } = await render(template);
		expect(messages, template).toEqual([]);
		expect(JSON.parse(`"${/<p .*?x<\/p>/.exec(html!)![0]}"`)).toBe(written);
	}
	const front = '---\nimport Card from "./Card.xph";\n---\n';
	for (const template of [
		`<Card icon={${written}} />`,
		`<Card {...{ icon: ${written} }} />`,
		`<Card icon={${written}}>y</Card>`,
		`{true && <Card icon={${written}} />}`,
	]) {
		const { html, messages } = await render(front + template);
		expect(messages, template).toEqual([]);
		expect(html, template).toContain(JSON.stringify(written).slice(1, -1));
	}
	for (const [template, message] of [
		['<p client:load>x</p>', 'Unsupported directive client:load'],
		['<p set:htm="x">x</p>', 'Unsupported directive set:htm'],
		["<p {...{ 'set:html': 'x' }}>x</p>", 'Unsupported spread attribute set:html'],
		['<xph.self @click="x" />', 'Components take props: put `@click` on an element.'],
	])
		expect((await render(template)).messages).toEqual([message]);
});

// What Astro's `addAttribute` writes for each value, with an empty value spelled `=""`.
it.each([
	['title', 'p', '="false"', '="true"', '="0"', '=""', '="x"'],
	['class', 'p', '="false"', '="true"', '="0"', '=""', '="x"'],
	['href', 'a', '="false"', '="true"', '="0"', '=""', '="x"'],
	['srcset', 'img', '="false"', '="true"', '="0"', '=""', '="x"'],
	['style', 'p', '="false"', '="true"', '="0"', '=""', '="x"'],
	['hx-boost', 'p', '="false"', '="true"', '="0"', '=""', '="x"'],
	['wire:poll', 'p', '="false"', '="true"', '="0"', '=""', '="x"'],
	['disabled', 'p', null, '', null, null, ''],
	['disabled', 'x-tag', '="false"', '="true"', '="0"', '=""', '="x"'],
	['hidden', 'p', null, '', '="0"', '=""', '="x"'],
	['download', 'x-tag', '="false"', '="true"', '="0"', '=""', '="x"'],
	['popover', 'x-tag', null, '', '="0"', '=""', '="x"'],
])('writes %s on <%s> like Astro', (name, tag, ...expected) => {
	for (const nothing of [null, undefined]) expect(staticAttribute(name!, nothing, tag!)).toBe('');
	expect([false, true, 0, '', 'x'].map((value) => staticAttribute(name!, value, tag!))).toEqual(
		expected.map((text) => (text === null ? '' : ' ' + name + text)),
	);
});

it.each([
	'wire:model.live.debounce.500ms="a > b"',
	'wire:poll.15s',
	`data-on:click__debounce.500ms="a = '}'"`,
	'hx-status:4xx="{"',
])('finds the server block after an expression with %s', async (attribute) => {
	const source = `---
export interface Server { n: number }
---
{true && <p ${attribute}>{'<script>'}</p>}
<script is:server>return { n: 1 };</script>
<b>{server.n}</b>`;
	const result = await compile(source, { filename: 'Late.xph', target: 'js' });
	expect(result.diagnostics).toEqual([]);
	expect(result.hasServerBlock).toBe(true);
});
