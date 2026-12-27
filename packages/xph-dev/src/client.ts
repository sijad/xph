/** Browser script the runtime loads on every page in development; it connects back to the dev server. */
export const client = `const script = new URL(import.meta.url);
const events = new EventSource(new URL('events', script));
let overlay;
function clear() {
  overlay?.remove();
  overlay = undefined;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The build that rendered a page, from the build query of its client script's URL.
function buildOf(doc) {
  for (const element of doc.querySelectorAll('script[src]')) {
    const src = new URL(element.getAttribute('src'), location.href);
    if (src.origin !== script.origin || src.pathname !== script.pathname) continue;
    return src.searchParams.get('build') ?? undefined;
  }
}
const fetchPage = async () => {
  const response = await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' });
  return { response, next: new DOMParser().parseFromString(await response.text(), 'text/html') };
};
let latest;
// The build this page shows: the one that rendered it, or that of the last update in place.
let shown = script.searchParams.get('build');
// A compiled server (Go, Rust) serves the new build only once it has been rebuilt and restarted,
// so render this page again until that build renders it: until then the old server may still answer,
// or none. Resolves to the fresh page, or undefined when a newer build arrived meanwhile.
// An untagged build is served at once.
async function rendered(build) {
  latest = build;
  if (build === null) return {};
  const deadline = Date.now() + 120000;
  // Node restarts in a moment, while Go and Rust may compile for minutes: ask less and less often.
  let wait = 50;
  for (;;) {
    if (latest !== build) return;
    try {
      const page = await fetchPage();
      const { status } = page.response;
      const current = buildOf(page.next);
      // A restarting server or a proxy in front of it may answer 502 to 504. A page without the
      // client, such as a server's own error page, is reloaded as it is.
      if (![502, 503, 504].includes(status) && (current === undefined || current === build))
        return page;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) return {};
    await sleep(wait);
    wait = Math.min(wait * 1.2, 250);
  }
}
// Set once this page needs a reload, even if none came of it yet. A newer build cancels its wait but
// must still reload the page, even when that build changed only styles: the server compared it with
// the build being waited for, not with the one this page shows.
let reloading = false;
async function reload(build) {
  reloading = true;
  if (await rendered(build)) location.reload();
}
// Reload a page that missed the update to the current build, as it was sent before the page connected.
// Only once the server renders that build: a cached page would otherwise reload forever.
async function catchUp(build) {
  if (shown === null || build === shown || build === latest) return;
  reloading = true;
  const page = await rendered(build);
  if (!page) return;
  // Otherwise the page is still behind, so the next update reloads it.
  if (page.next && buildOf(page.next) === build) location.reload();
}
// Hashed stylesheet URLs change with their content, so take the new set from a fresh render of this page.
// Same-origin stylesheets whose URL is unchanged may still be stale, so they are fetched again too.
async function swapStyles(next) {
  const selector = 'link[rel="stylesheet"][href]';
  const url = (link) => {
    const href = new URL(link.getAttribute('href'), location.href);
    href.searchParams.delete('xph-dev');
    return href.href;
  };
  const current = [...document.querySelectorAll(selector)];
  const wanted = [...next.querySelectorAll(selector)].map(url);
  const old = current.filter((link) => !wanted.includes(url(link)));
  const loads = [];
  // Order decides which rules win: each goes where it was, or else right after the one before it.
  let last;
  const isNext = (link) => !last || last.compareDocumentPosition(link) & 4; // following
  const insert = (href, existing) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    if (existing && isNext(existing)) existing.before(link);
    else if (last) last.after(link);
    else if (current.length) current[0].before(link);
    else document.head.append(link);
    last = link;
    loads.push(new Promise((resolve, reject) => {
      link.onload = resolve;
      link.onerror = reject;
    }));
  };
  for (const href of wanted) {
    const existing = current.find((link) => url(link) === href);
    if (!existing) insert(href);
    else if (new URL(href).origin === location.origin) {
      const fresh = new URL(href);
      fresh.searchParams.set('xph-dev', Date.now());
      insert(fresh.href, existing);
      old.push(existing);
    } else if (isNext(existing)) last = existing;
  }
  await Promise.all(loads);
  for (const link of old) link.remove();
}
// The scripts of components, whose hashed URLs change with everything they import.
const entriesOf = (doc) =>
  [...doc.querySelectorAll('script[src]')]
    .map((element) => new URL(element.getAttribute('src'), location.href).href)
    .filter((src) => /\\/entry-\\d+-[\\w-]+\\.js$/.test(new URL(src).pathname));
let entries;
// Run the scripts that are new in a fresh render, then have the islands take their code from them.
// The server asks for this only when no scripts but those of islands changed.
async function swapIslands(next) {
  const wanted = entriesOf(next);
  const added = wanted.filter((src) => !(entries ?? entriesOf(document)).includes(src));
  entries = wanted;
  await Promise.all(added.map((src) => {
    // An undone edit brings back a URL that already ran, and would not run again.
    const fresh = new URL(src);
    fresh.searchParams.set('xph-dev', Date.now());
    return import(fresh.href);
  }));
  if (added.length)
    for (const island of document.querySelectorAll('xph-island')) island.refresh?.();
}
let updates = 0;
let applied = Promise.resolve();
// Bring this page up to date with a build in place. Compares the page with a fresh render, so a
// newer update also covers the ones it overtakes.
async function update(build) {
  const id = ++updates;
  const fresh = await rendered(build);
  if (!fresh) return;
  const { response, next } = fresh.response ? fresh : await fetchPage();
  if (id !== updates) return;
  if (!response?.ok) throw new Error('Status ' + response?.status);
  await (applied = applied.then(() => swapStyles(next)).then(() => swapIslands(next)));
  shown = buildOf(next) ?? shown;
}
events.addEventListener('current', (event) => {
  catchUp(JSON.parse(event.data));
});
events.addEventListener('reload', (event) => {
  reload(JSON.parse(event.data));
});
for (const name of ['styles', 'islands'])
  events.addEventListener(name, (event) => {
    clear();
    const build = JSON.parse(event.data);
    if (reloading) reload(build);
    else update(build).catch(() => location.reload());
  });
events.addEventListener('ok', clear);
events.addEventListener('failed', (event) => {
  const message = JSON.parse(event.data);
  console.error('[xph] ' + message);
  clear();
  overlay = document.createElement('pre');
  overlay.textContent = message;
  overlay.title = 'Click to dismiss';
  overlay.style.cssText = 'position:fixed;inset:auto 0 0 0;z-index:2147483647;max-height:50vh;overflow:auto;margin:0;padding:16px;background:#1e1e1e;color:#ff8080;font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;border-top:3px solid #ff5555;cursor:pointer';
  overlay.onclick = clear;
  document.body.append(overlay);
});
`;
