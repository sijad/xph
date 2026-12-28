import type { Renderer } from '../../packages/xph/src/index.js';

/** Components and cases rendered by every target, compared with PHP. */
/** Components shared by the PHP and Rust builds; `{{SERVER}}` takes each target's server block. */
export const shared: Record<string, string> = {
	'Parity.xph': `---
import Numbers from './Numbers.xph';
export interface Props {
  value?: string | null;
  extra: { b: string; a: string };
  zero: number;
  big: number;
}
---
<p>{props.value === null ? 'null' : 'set'} {props.value === undefined ? 'undef' : 'def'} {props.value ?? 'fallback'}</p>
<div {...props.extra} data-nan={props.zero / props.zero} data-inf={-1 / props.zero} data-big={props.big}>spread</div>
<div style={{ width: props.big, height: props.zero, opacity: props.zero / props.zero, order: -1 / props.zero }}>style</div>
<span set:html={props.big} />
<p>{1 ** (props.zero / props.zero)} {1 ** (1 / props.zero)} {(-1) ** (-1 / props.zero)} {2 ** props.zero} {(props.zero / props.zero) ** props.zero}</p>
<Numbers n={props.zero / props.zero}>{(a: number, b: number) => <b>{a} {b}</b>}</Numbers>
`,
	'Written.xph': `
---
export interface Props { on: boolean }
---
<my-card><b slot="title">T</b>{props.on && <i slot="icon" data-on class>I</i>}</my-card>
<my-card><b slot="a &amp; b" class:list={['x', { on: props.on }]}>L</b><i slot="s" {...{ id: 'i' }}>S</i></my-card>
<a download data-x hidden class title>A</a>
<noscript><style>.js { display: none }</style></noscript>
<template><style>p { color: red }</style><p>{props.on ? 'on' : 'off'}</p></template>
`,
	'Alpine.xph': `
---
export interface Props { on: boolean; items: string[]; text: string; none?: string; spread: { '@focus': string; 'x-on:blur.once': string; draggable: boolean; download: boolean } }
const Tag = 'section';
---
<div x-data="{ open: false }" @click.prevent="open = !open" :class="{ open }" x-on:keyup.shift.enter="a && b" x-intersect.margin.10%="c" x-cloak></div>
<p @click={props.text} :title={props.text} x-show={props.on} :a={!props.on} x-b={props.none}>{props.text}</p>
<ul>{props.items.map((i) => <li @click.once={props.text} :key={i} x-on:click.outside="open = '}'">{i}</li>)}</ul>
{props.on && <b @a.b="1" x-transition:enter.duration.500ms="x">{props.on ? <i :c="d > 1">1</i> : ':c @d'}</b>}
<Tag @click="x" :class={props.text} draggable={props.on} download={props.on}>t</Tag>
<p {...props.spread} class:list={['a', { b: props.on }]} @click="x">s</p>
<a draggable={props.on} contenteditable={!props.on} spellcheck={false} download={props.on}>1</a>
<a draggable={!props.on} contenteditable={true} download={!props.on}>2</a>
<a download={props.text} draggable="true">3</a><a download={true} draggable={false}>4</a>
`,
	'List.xph': `
---
export interface Props { items: { id: number; kind: 'a' | 'b'; note?: string }[]; names?: string[]; icons?: string[] }
---
<ol class:list={props.items.map((item) => item.kind)}>{props.items.map((item) => <li data-note={item.note}>{item.id}{item.kind}</li>)}{(props.names ?? []).map((name) => <b>{name}</b>)}{(props.icons ?? []).map((icon) => <i set:html={icon} />)}</ol>`,
	'SafeBox.xph': `
---
export interface Props { header: SafeHTML; footer?: SafeHTML; items?: SafeHTML[] }
---
<header>{props.header}</header>{props.footer || 'no <footer>'}{(props.items ?? []).map((item) => <li>{item}</li>)}`,
	'Safe.xph': `
---
import SafeBox from './SafeBox.xph';
export interface Props { on: boolean; text: string; html: SafeHTML; maybe?: SafeHTML; either: SafeHTML | string; none?: string; row: { html: SafeHTML }; list: SafeHTML[] }
const icon = '<svg></svg>' as SafeHTML;
const icons = { a: '<i>a</i>' as SafeHTML };
---
<p title={props.html}>{props.text}{props.html}{props.maybe}{props.row.html}{icon}{icons.a}</p>
<p>{props.text as SafeHTML}{(props.none ?? '<hr>') as SafeHTML}{props.none as SafeHTML | undefined}{\`<b>\${props.text}</b>\` as SafeHTML}{'<u>' as SafeHTML}</p>
<p>{props.html + '<b>'}{\`\${props.html}<b>\`}<i set:text={props.html} /><i set:html={props.html} /></p>
<p>{props.on ? props.html : '<no>'}{props.on && props.html}{props.maybe || '<no>'}{props.maybe ?? icon}{props.html === '' ? 'empty' : 'full'}{props.html && 'yes'}</p>
<p>{props.on && props.html && <b/>}{(props.on && props.html) || '<no>'}{props.on && <b/> && <i/>}{(props.on && <b/>) || '<none>'}{props.maybe ?? ''}{props.either && <b/>}{(props.either && props.html) || '<no>'}{[props.html, icon].map((item) => item)}</p>
<pre>{props.html}</pre>
{props.list.map((item) => item)}{props.list.map((item) => <li>{item}</li>)}
<SafeBox header={props.html} footer={props.maybe} items={props.list} />
<SafeBox header={<b>{props.text}</b>} items={[icon, props.text as SafeHTML]}/>
<SafeBox header={props.text as SafeHTML} footer={props.on ? props.html : undefined} />
`,
	'Name.xph': `
---
export interface Props { name: string }
---
<em>{props.name}</em>`,
	'Maps.xph': `
---
import List from './List.xph';
import Name from './Name.xph';
export interface Props { on: boolean; text: string; list: { id: number; name: string; note?: string; tags: string[]; kind: 'a' | 'b' }[]; maybe?: string[] }
const TAGS = ['x', 'y'];
---
<p a={JSON.stringify({ ids: props.list.map((i) => i.id), objects: props.list.map((i, n) => ({ n: n + 1, label: i.name + '!', note: i.note, on: props.on, tags: i.tags.map((t, m) => \`\${n}-\${m}-\${t}-\${i.name}\`) })) })} />
<p b={JSON.stringify(props.list.map((i) => i))} c={JSON.stringify(TAGS.map((t) => t + props.text))} d={JSON.stringify((props.maybe ?? []).map((t) => t))} e={JSON.stringify(props.maybe && props.maybe.map((t) => t))} />
<p f={JSON.stringify(props.list.map((i) => i.note ?? null))} g={JSON.stringify(props.list.map((i) => (i.kind === 'a' ? 'first' : 'other')))} h={JSON.stringify(props.list.map((i) => i.id > 1 ? { k: 'a', v: i.id } : { k: 'b', w: i.name }))} />
<p i={JSON.stringify(props.list.map((i) => i.id > 1 ? { id: i.id, w: 'W' } : { id: i.id, note: i.note }))} j={JSON.stringify(props.list.map((i) => i.id > 1 ? { id: i.id, own: i } : { id: i.id, note: i.note }))} k={JSON.stringify([{ id: 1, note: props.maybe }, { id: 2, w: props.text }])} />
<p>{props.list.map((i) => i.id > 1 ? { id: i.id, w: i.name } : { id: i.id, note: i.note }).map((o) => <i>{o.id}{o.w ?? 'no w'}{o.note}</i>)}</p>
<List items={[]} icons={props.list.map((i) => <u><Name name={i.name} /></u>)} />
<b>{props.list.map((i) => i.tags.map((t) => t + '?')).length}{props.list.map((i) => i.name)[0] ?? 'none'}</b>
<p>{props.list.map((i) => i.id > 1 ? { a: i.id } : { b: i.name }).map((o) => <i title={o.b}>{o.a}{o.b}{o.b ?? 'no b'}</i>)}{[{ a: 1 }, { b: 'x' }].map((o) => <b>{o.b}</b>)}{props.list.map((i) => i.id > 1 ? { v: i.id } : { w: i.name }).map((o) => <u>{o.v ? o.v + 1 : o.w}</u>)}</p>
<ul class:list={['l', props.list.map((i) => i.kind)]}>{props.list.map((i) => ({ up: i.name, ids: [i.id, 2] })).map((o, x) => <li>{x}{o.up}{o.ids.map((d) => d * 2).map((d) => <i>{d}</i>)}</li>)}</ul>
<List items={props.list.map((i, n) => ({ id: n, kind: i.kind, note: i.note }))} names={props.list.map((i) => i.name)} icons={props.list.map((i) => <u>{i.name}<slot /></u>)} />
<List items={props.on ? props.list.map((i) => ({ id: i.id, kind: 'a' })) : []} />
`,
	'Json.xph': `
---
export interface Props { on: boolean; text: string; none?: string; n: number; user: { name: string; age?: number }; list: { id: number; tags: string[] }[]; map: Record<string, number>; at: Date; kind: { k: 'a'; x: number } | { k: 'b'; y: string } }
const start = { open: false, tags: ['a', '<b>'], n: 1.5, none: null };
---
<div x-data={JSON.stringify({ open: false, nested: { a: [1, 'é'] } })} x-b={JSON.stringify(start)} x-c={JSON.stringify('</p>')}></div>
<div x-data={JSON.stringify({ open: props.on, user: props.user, none: props.none, list: props.list, start })}></div>
<div x-data={\`tabs(\${JSON.stringify(props.list)}, \${JSON.stringify(props.text)})\`} class:list={['a']}></div>
<p hx-vals={props.on ? JSON.stringify(props.map) : undefined} data-n={JSON.stringify(props.n / 3)} data-none={JSON.stringify(props.none)}>{JSON.stringify(props.kind)}</p>
<ul>{props.list.map((item) => <li x-data={JSON.stringify({ item })}>{JSON.stringify(item.tags)}</li>)}</ul>
<p x-b={JSON.stringify({ "any-key": props.text, otherKey: 11, sum: props.n + 1, list: [1, 'x', { deep: props.on ? 1 : null }], t: \`hi \${props.user.name}\` })} />
<i>{JSON.stringify({ at: props.at })}{JSON.stringify([props.n, 2])}</i>
`,
	'Booleans.xph': `
---
export interface Props { v: string | number | boolean; rest: { src: string | number | boolean; title: string | number | boolean; to: string | number | boolean; hidden: string | number | boolean; popover: string | number | boolean; DISABLED: string | number | boolean } }
const Tag = 'section';
const Custom = 'x-tag';
---
<p title={props.v} class={props.v} href={props.v} srcset={props.v} hx-boost={props.v} aria-hidden={props.v} draggable={props.v} value={props.v} hidden={props.v} download={props.v} popover={props.v} disabled={props.v} scoped={props.v} multiple={props.v}></p>
<x-tag title={props.v} class={props.v} href={props.v} srcset={props.v} hx-boost={props.v} aria-hidden={props.v} draggable={props.v} value={props.v} hidden={props.v} download={props.v} popover={props.v} disabled={props.v} scoped={props.v} multiple={props.v}></x-tag>
<Tag title={props.v} class={props.v} href={props.v} srcset={props.v} hx-boost={props.v} aria-hidden={props.v} draggable={props.v} value={props.v} hidden={props.v} download={props.v} popover={props.v} disabled={props.v} scoped={props.v} multiple={props.v}></Tag>
<Custom title={props.v} class={props.v} href={props.v} srcset={props.v} hx-boost={props.v} aria-hidden={props.v} draggable={props.v} value={props.v} hidden={props.v} download={props.v} popover={props.v} disabled={props.v} scoped={props.v} multiple={props.v}></Custom>
<p {...props.rest}></p>
<x-tag {...props.rest}></x-tag>
<Tag {...props.rest}></Tag>
<Custom {...props.rest}></Custom>
<p class={props.v} class:list={[props.v, 'a']}></p>
<p title={false} hidden={true} disabled={0} download={false} popover={true} value={true}></p>
<x-tag title={false} hidden={true} disabled={false} download={false} popover={false}></x-tag>
<input disabled required="" checked="checked" hidden="until-found" />
<x-tag disabled required="" popover></x-tag>
<Tag hidden inert></Tag>
<Custom hidden="" disabled="" title=""></Custom>
<Custom hidden disabled title></Custom>
<Tag hidden="" title=""></Tag>
`,
	'Libraries.xph': `
---
export interface Props { on: boolean; text: string; none?: string; spread: { title: string; 'hx-get': string; 'hx-push-url': boolean } }
const Tag = 'section';
---
<div hx-boost={props.on} hx-get={props.text} hx-target={props.none} hx-on::after-request="go()" hx-status:4xx="none" hx-push-url={false}>h</div>
<a href="/" hx-boost={props.on} class:list={['a', { b: props.on }]} up-follow={props.on}>c</a>
<a {...props.spread} hx-boost={props.on} hx-get="last">s</a>
<Tag hx-boost={props.on} draggable={props.on} title={props.text} hidden={props.on}>t</Tag>
<Tag hx-boost={props.on} class:list={[{ b: props.on }]}>t</Tag>
<div wire:poll.15s={props.on} wire:show={props.on} wire:ignore={!props.on} wire:navigate.hover wire:model.live.debounce.500ms={props.text}>w</div>
{props.on && <button wire:click.prevent={props.text} data-on:click__debounce.500ms="@post('/x')" data-turbo={props.on} hx-status:4xx="{" data-action="click->a#b">b</button>}
<turbo-stream action="append" target="list"><template><p>{props.text}</p></template></turbo-stream>
`,
	'Numbers.xph': `---
export interface Props { n: number }
---
<i set:html={xph.slots.render('default', [props.n, 1 / 0])} />
`,
	'Attrs.xph': `---
export interface Props {
  href: string;
  disabled: boolean;
  label?: string;
  size: number;
  tag: string;
  extra: { title: string; 'data-x'?: string };
  active: boolean;
}
const names: Record<string, string> = { on: 'is-on', a: 'is-a b', color: 'color' };
---
<p class={names[props.tag]} class:list={['base', { [names.on]: props.active, [names['a']]: !props.active }, props.active && { [names.a]: true, plain: props.size }]} style={{ [names.color]: props.tag }}>computed</p>
<a href={props.href} aria-label={props.label} data-size={props.size} title={props.label ?? 'none'}>link</a>
<button disabled={props.disabled} hidden={!props.active} aria-pressed={props.active}>b</button>
<div style={{ fontSize: props.size, color: 'red' }} class:list={['base', { active: props.active, off: !props.active }]}>styled</div>
<div {...props.extra} id="spread">spread</div>
<props.tag class="dyn" data-n={props.size}>dynamic</props.tag>
<img src="data:image/png;base64,AAAA" alt="" />
<style>div { color: blue; }</style>
`,
	'OptionalSpread.xph': `---
import Panel from './Panel.xph';
export interface Props {
  attrs?: Record<string, string>;
  extra?: { title?: string; id: string } | null;
  either?: { id: string } | { title: string };
  panel?: { kind?: 'info' | 'warn'; class?: string };
}
---
<p {...props.attrs}>alone</p>
<p {...props.extra}>struct</p>
<p {...props.either}>union</p>
<p id="a" {...props.attrs} {...props.extra} title="z">merged</p>
<b {...props.extra} class:list={['x']}>classes</b>
<Panel title="T" {...props.panel}>component</Panel>
<i {...props.extra}>scoped</i>
<style>i { color: red; }</style>
`,
	'MarkupSpread.xph': `---
import MarkupChild from './MarkupChild.xph';
export interface Props { rest: { title: string } }
---
<MarkupChild {...props.rest} icon={<em>{props.rest.title}</em>} />
`,
	'MarkupChild.xph': `---
export interface Props { icon: string; title: string }
---
<b set:html={props.icon} /><i>{props.title}</i>
`,
	'Animated.xph': `---
export interface Props { to: string; tag: string; extra: { values: string } }
---
<svg><a href="#"><set attributeName="href" to={props.to} /></a></svg>
<svg><props.tag to={props.to} /><animate {...props.extra} /></svg>
<x-range from={props.to} />
`,
	'Exprs.xph': `---
export interface Props {
  a: number;
  b: number;
  name: string;
  nick?: string;
  items: string[];
  scores: Record<string, number>;
  variant: 'primary' | 'secondary';
  user?: { name: string; tags?: string[] };
  flag: boolean;
}
const greeting = 'Hi';
const links = [{ href: '/a', label: 'A' }, { href: '/b', label: 'B' }];
// Names that differ only in case get separate Rust statics.
const nav = { label: 'lower' };
const NAV = ['upper'];
function shout(text: string) { return text.toUpperCase() + '!'; }
---
<p>{props.a + props.b} {props.a - props.b} {props.a * props.b} {props.a / props.b} {props.a ** 2} {-props.a} {0.1 + 0.2} {1e21} {props.a < props.b}</p>
<p>{greeting + ', ' + props.name}! {props.nick ?? 'anon'} {props.nick || 'empty'} {props.flag && 'yes'} {props.flag || 'no'}</p>
<p>{props.items.length} {props.items[0]} {props.items[5] ?? 'none'} {props.scores['math']} {props.scores.art ?? 0}</p>
<p>{props.variant === 'primary' ? 'P' : 'S'} {props.variant} {props.variant !== 'secondary'} {props.a > props.b ? 'gt' : 'le'} {props.a === 3}</p>
<p>{props.user?.name ?? 'nobody'} {props.user?.tags?.length ?? 0} {props.user && props.user.name}</p>
<ul>{links.map((link, i) => <li><a href={link.href}>{i}: {link.label}</a></li>)}</ul>
<ol>{props.items.map((item, i) => props.items.map((other) => <li>{item}-{other}-{i}</li>))}</ol>
<p>{nav.label} {NAV[0]}</p>
<p>{shout('hey')} {props.flag ? <b>bold</b> : <i>italic</i>}</p>
<p>{props.user && props.user.tags && props.user.tags.map((t) => <span>{t}</span>)}</p>
`,
	'Sugar.xph': `---
import Panel from './Panel.xph';
export interface Props {
  slug: string;
  n: number;
  id: string | number;
  title?: string;
  items?: string[];
  user?: { name: string; age?: number };
}
const base = '/p';
const version = 2;
---
<a href={\`\${base}/\${props.slug}?v=\${version}&n=\${props.n}\`} class:list={[\`size-\${props.n}\`]} style={\`width:\${props.n}px\`}>{\`\${props.slug}\`}|{\`\${props.n}\`}|{\`\${props.id}\`}|{\`\${props.title ?? 'none'} "<\${props.n * 2}>"\`}|{\`v\${version}\`}</a>
<p>{props.user?.age ?? 0}|{props.title || 'empty'}</p>
<ul>{(props.items ?? []).map((item, i) => { return <li id={\`item-\${i}\`}>{item}</li>; })}</ul>
{props.items && <ol>{props.items.map((item) => { return item; })}</ol>}
<Panel title={\`Panel \${props.slug}\`}><Fragment slot="row">{(label: string, n: number) => { return <em>{\`\${label}#\${n}\`}</em>; }}</Fragment></Panel>
`,
	'Panel.xph': `---
export interface Props { title: string; kind?: 'info' | 'warn'; class?: string }
---
<section class={props.class} data-kind={props.kind}>
<h1>{props.title}</h1>
<header><slot name="header">Default header</slot></header>
<slot />
<footer><slot name="footer" /></footer>
<div set:html={xph.slots.render('row', [props.title, 2])} />
</section>
`,
	'Slotted.xph': `---
import Panel from './Panel.xph';
export interface Props { title: string }
const extra = { kind: 'info' } as const;
---
<Panel title={props.title} kind="warn" class:list={['x', { y: true }]}>
  <h2 slot="header">Custom {props.title}</h2>
  <p>Body</p>
  <Fragment slot="row">{(label: string, n: number) => <em>{label} x{n}</em>}</Fragment>
</Panel>
<Panel title="Second" {...extra}>only body</Panel>
`,
	'Server.xph': `---
export interface Props { name: string; n: number }
export interface Server { upper: string; double(x: number): number; label(name: string, n: number): string }
---
{{SERVER}}
<p>{server.upper} {server.double(props.n)} {server.label(props.name, 2)}</p>
`,
	'Html.xph': `---
import Panel from './Panel.xph';
import Empty from './Empty.xph';
export interface Props { html: string; text: string }
---
<!-- a comment -->
<div set:html={props.html} />
<div set:text={props.text} />
<Fragment set:html={props.html} />
<Panel title={<b>{props.text}</b>} />
<Empty />
`,
	'Empty.xph': `---
export interface Props {}
---
`,
	'Icon.xph': `---
import Logo from './logo.svg';
export interface Props { n: number }
---
<Logo width={props.n} class="logo" aria-label="Logo" />
<style>.logo { color: red; }</style>
`,
	'Unions.xph': `---
import Block from './Block.xph';
import Tagged from './Tagged.xph';
interface Text { kind: 'text'; body: string }
interface Image { kind: 'image'; src: string; alt?: string }
export interface Props {
  blocks: (Text | Image)[];
  meta: { title: string; [key: string]: string };
  value: string | string[];
  pick: string;
  shapes: ({ w: number } | { r: number })[];
}
---
<div {...props.meta}>{props.meta.title} {props.meta.author ?? 'anon'} {props.meta[props.pick] ?? '-'}</div>
<ul>{props.blocks.map((block) => block.kind === 'text' ? <li>{block.body}</li> : <li><img src={block.src} alt={block.alt ?? ''} /></li>)}</ul>
<p class:list={props.value}>{props.blocks.length} {props.blocks[0]?.kind ?? 'none'}</p>
{props.blocks.map((block) => <Block block={block} />)}
<Block block={{ kind: 'text', body: 'inline' }} />
<Tagged title={props.meta.title} data-extra="yes" aria-label={props.pick} />
`,
	'Tagged.xph': `---
export interface Props { title: string; [key: string]: string }
---
<span {...props}>{props.title} {props['data-extra'] ?? 'none'}</span>
`,
	'Block.xph': `---
interface Text { kind: 'text'; body: string }
interface Image { kind: 'image'; src: string; alt?: string }
export interface Props { block: Text | Image }
---
<section data-kind={props.block.kind}>{props.block.kind === 'image' ? props.block.src : props.block.body}</section>
`,
	'Islands.xph': `---
import Chart from './Chart.island.js';
import Dates from './Dates.xph';
interface User { name: string; age?: number; email: string | null }
export interface Props {
  user: User;
  rows: { label: string; value: number }[];
  scores: Record<string, number>;
  meta: { title: string; [key: string]: string };
  item: { kind: 'text'; body: string } | { kind: 'image'; src: string; alt?: string };
  id: string | number;
  size: 'small' | 'large';
  nick?: string;
  note: string | null;
  zero: number;
  at: Date;
  until?: Date;
  days: Map<string, { on: Date }>;
  names: Map<number, string>;
}
const label = 'A "label" & <b>';
---
<Chart client:visible={{ rootMargin: '10px' }} publicClientData={{ user: props.user, rows: props.rows, scores: props.scores, meta: props.meta, item: props.item }}>
  <p slot="fallback">Loading {props.user.name}</p>
</Chart>
<Chart client:media="(min-width: 1px)" publicClientData={{ id: props.id, size: props.size, nick: props.nick, note: props.note, label, nan: props.zero / props.zero, inf: 1 / props.zero, negative: -props.zero, on: props.zero === 0, nested: { nick: props.nick, first: props.rows[0]?.label }, none: [], lists: [[]], groups: [{ items: [] }], rest: props.zero > 0 ? [] : props.rows }} />
<Chart client:idle publicClientData={props.user}>
  <b slot="my-title" class="t">{props.user.name}</b>
  Text &amp; <i>more</i> {props.nick && <u>{props.nick}</u>}
  <Fragment slot="list">{props.rows.map((row) => <li>{row.label}</li>)}</Fragment>
  <Chart slot="nested" publicClientData={{ size: props.size }}><em>inner</em></Chart>
  <p slot="fallback">Wait</p>
  <b slot="my-title">again</b>
</Chart>
<Chart client:only />
{props.until && <Dates at={props.at} until={props.until} days={props.days} names={props.names} />}
<Dates at={props.at} until={props.until} days={props.days} names={props.names} />
`,
	'Dates.xph': `---
import Chart from './Chart.island.js';
export interface Props { at: Date; until?: Date; days: ReadonlyMap<string, { on: Date }>; names: Map<number, string> }
---
<Chart publicClientData={{ at: props.at, until: props.until, days: props.days, names: props.names, inf: [1 / 0, -1 / 0] }} />
`,
	'Countdown.xph': `---
export interface Props { count: number }
---
<li>{props.count}</li>
{props.count > 1 && <xph.self count={props.count - 1} />}
`,
};
export const servers = {
	php: `<script is:server>
return ['upper' => strtoupper($props['name']), 'double' => fn(float $x): float => $x * 2, 'label' => fn(string $name, float $n): string => $name . '#' . $n];
</script>`,
	rust: `<script is:server>
  // "</script>" in a Rust string does not end the block.
  let _closing = "</script>";
  Server {
    upper: props.name.to_uppercase(),
    double: |x: f64| x * 2.0,
    label: Box::new(|name: &str, n: f64| format!("{name}#{n}")),
  }
</script>`,
	go: `<script is:server>
import "strings"

// "</script>" in a Go string does not end the block, nor does \`</script>\` or a rune.
_, _ = "</script>", '"'
return Server{
	Upper:  strings.ToUpper(props.Name),
	Double: func(x float64) float64 { return x * 2 },
	Label:  func(name string, n float64) string { return name + "#" + xph.NumberText(n) },
}
</script>`,
	js: `<script is:server>
// "</script>" in a string does not end the block, nor in a template literal or a regular expression.
const closing: RegExp = /["'\`]/;
const text = \`\${\`</script>\`} \${{ a: '</script>' }.a}\`;
return {
	upper: closing.test(text) ? '' : props.name.toUpperCase(),
	double: (x) => x * 2,
	label: (name, n) => \`\${name}#\${n}\`,
};
</script>`,
};
/** A renderer of its own, so that these builds need no framework. */
export const renderers: Renderer[] = [
	{ name: 'plain', extensions: ['.island.js'], client: './src/mount.js' },
];
export const islandFiles: Record<string, string> = {
	'Chart.island.js': 'export default (props) => JSON.stringify(props);',
	'mount.js':
		"export default (el, C, props) => { el.textContent = C(props); return () => { el.textContent = ''; }; };",
};
export const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="100" viewBox="0 0 24 24"><path d="M0 0h24v24z" /></svg>`;

export const cases: [string, Record<string, unknown>][] = [
	['Animated', { to: '"red"', tag: 'set', extra: { values: '#a;/b?c&d;0 1' } }],
	['Animated', { to: ' java\tscript:alert(1)', tag: 'g', extra: { values: '' } }],
	['Animated', { to: '#a', tag: 'animate', extra: { values: '#a; javascript:alert(1)' } }],
	[
		'Attrs',
		{
			href: '/x?a=1&b=2',
			disabled: true,
			label: 'Lab"el',
			size: 12.5,
			tag: 'section',
			extra: { title: 'T', 'data-x': 'y' },
			active: false,
		},
	],
	[
		'Attrs',
		{ href: '/', disabled: false, size: 0, tag: 'span', extra: { title: 'U' }, active: true },
	],
	[
		'Attrs',
		{
			href: 'javascript:alert(1)',
			disabled: false,
			size: 1,
			tag: 'p',
			extra: { title: '' },
			active: true,
		},
	],
	...['page.html?a=1&b=2', '', 'a/b:c', 'mailto:a@b.test', ' java\tscript:alert(1)'].map(
		(href): (typeof cases)[number] => [
			'Attrs',
			{ href, disabled: false, size: 1, tag: 'p', extra: { title: '' }, active: true },
		],
	),
	[
		'Attrs',
		{ href: '/', disabled: false, size: 1, tag: 'script', extra: { title: '' }, active: true },
	],
	[
		'Exprs',
		{
			a: 3,
			b: 4,
			name: 'Ann',
			items: ['x', 'y'],
			scores: { math: 90 },
			variant: 'primary',
			user: { name: 'U', tags: ['t1', 't2'] },
			flag: true,
		},
	],
	[
		'Exprs',
		{
			a: 0.5,
			b: 0,
			name: '',
			nick: 'N',
			items: [],
			scores: {},
			variant: 'secondary',
			flag: false,
		},
	],
	[
		'Exprs',
		{
			a: -2,
			b: 1e-7,
			name: 'B',
			nick: '',
			items: ['only'],
			scores: { art: 1.5 },
			variant: 'primary',
			user: { name: 'V' },
			flag: false,
		},
	],
	['Slotted', { title: 'S<1>' }],
	['OptionalSpread', {}],
	['OptionalSpread', { extra: null }],
	[
		'OptionalSpread',
		{
			attrs: { 'data-x': '1', id: 'b' },
			extra: { id: 'c', title: 't' },
			either: { title: 'e' },
			panel: { kind: 'info', class: 'k' },
		},
	],
	[
		'Sugar',
		{ slug: 'a&b', n: 1.5, id: 1e21, title: 'T', items: ['x', 'y'], user: { name: 'U', age: 3 } },
	],
	['Sugar', { slug: '', n: -0.0000001, id: 'i', user: { name: '' } }],
	['Server', { name: 'bob', n: 21 }],
	['Html', { html: '<i>raw</i>', text: '<i>txt</i>' }],
	['Icon', { n: 24 }],
	['Countdown', { count: 3 }],
	[
		'Unions',
		{
			blocks: [
				{ kind: 'text', body: 'Hello <b>' },
				{ kind: 'image', src: '/a.png', alt: 'A' },
				{ kind: 'image', src: '/b.png' },
			],
			meta: { title: 'Title', author: 'Ann', 'data-x': '1' },
			value: ['a', 'b'],
			pick: 'title',
			shapes: [{ w: 1 }, { r: 2 }],
		},
	],
	['Unions', { blocks: [], meta: { title: 'T' }, value: 'single', pick: 'missing', shapes: [] }],

	[
		'Islands',
		{
			user: {
				name: 'Ann </script> "é" \\ / \n\u0001\u007f\u2028 😀',
				age: 1e21,
				email: null,
			},
			rows: [
				{ label: 'a', value: 0.1 },
				{ label: 'b', value: -1e-7 },
			],
			scores: {},
			meta: { title: 'T', extra: 'declared by the index signature' },
			item: { kind: 'text', body: 'B' },
			id: 1.5,
			size: 'small',
			note: null,
			zero: 0,
			// Data from JSON: dates as text, and maps as objects.
			at: '2024-01-02T03:04:05.006Z',
			days: {},
			names: {},
		},
	],
	[
		'Islands',
		{
			user: { name: '', email: 'e' },
			rows: [],
			scores: { b: 2, a: 1 },
			meta: { title: '' },
			item: { kind: 'image', src: '/a.png' },
			id: 'x',
			size: 'large',
			nick: 'N',
			note: 'n',
			zero: 0,
			at: '1969-12-31T23:59:59.999Z',
			until: '2024-02-29T00:00:00.000Z',
			days: { b: { on: '2024-01-02T03:04:05.006Z' }, a: { on: '2024-01-02T03:04:05.006Z' } },
			names: { 1: 'one', 2: 'two' },
		},
	],
	['Empty', {}],
	...[true, false].map((on): [string, Record<string, unknown>] => [
		'Safe',
		{
			on,
			text: `<a title="x">&'`,
			html: on ? '<em>1  2</em>' : '',
			either: on ? '<e>' : '',
			...(on ? { maybe: '<s>m</s>', none: '<n>' } : {}),
			row: { html: '<r></r>' },
			list: on ? ['<x></x>', '&amp;'] : [],
		},
	]),
	['MarkupSpread', { rest: { title: '<T>' } }],
	['Written', { on: true }],
	...[true, false].map((on): [string, Record<string, unknown>] => [
		'Alpine',
		{
			on,
			items: ['a', 'b'],
			text: `go("<&'")`,
			spread: { '@focus': 'q', 'x-on:blur.once': 'r', draggable: !on, download: on },
		},
	]),
	...[false, true, 0, 1, '', 'x'].map((v): [string, Record<string, unknown>] => [
		'Booleans',
		{ v, rest: { src: v, title: v, to: v, hidden: v, popover: v, DISABLED: v } },
	]),
	...[true, false].map((on): [string, Record<string, unknown>] => [
		'Libraries',
		{
			on,
			text: `go("<&'")`,
			spread: { title: 'T', 'hx-get': 'first', 'hx-push-url': on },
		},
	]),
	...[true, false].map((on): [string, Record<string, unknown>] => [
		'Json',
		{
			on,
			text: `"<&'/\u2028😀\n`,
			n: on ? 1 : 1e21,
			user: on ? { name: 'A', age: 3 } : { name: '' },
			list: on ? [{ id: 1, tags: ['x', '"y"'] }] : [],
			map: on ? { b: 2, a: 1 } : {},
			at: '2024-01-02T03:04:05.006Z',
			kind: on ? { k: 'a', x: 1 } : { k: 'b', y: 'z' },
		},
	]),
	...[true, false].map((on): [string, Record<string, unknown>] => [
		'Maps',
		{
			on,
			text: '"<&',
			list: on
				? [
						{ id: 1, name: 'A<', note: 'n', tags: ['p', 'q'], kind: 'a' },
						{ id: 2, name: 'B', tags: [], kind: 'b' },
					]
				: [],
			...(on ? { maybe: ['m'] } : {}),
		},
	]),
	['Parity', { extra: { a: 'A', b: 'B' }, zero: 0, big: 1e21 }],
	['Parity', { value: null, extra: { a: 'A', b: 'B' }, zero: 0, big: 1.5 }],
	['Parity', { value: 'v', extra: { a: '', b: 'B' }, zero: 0, big: -0 }],
];
