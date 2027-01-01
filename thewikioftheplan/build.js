// Turns the markdown in wiki-markdown/ into a static site that opens straight from disk.
//
//   node wiki-html/build.js [sourceDir] [outputDir]
//
// Defaults: wiki-markdown/ -> wiki-html/site/. The output folder is replaced on every run,
// so edit the markdown (or this file), never the output.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { render, renderInline, sanitize } from '../src/markdown.js';
import { slugify, extractLinks } from '../src/slug.js';
import { excerpt, DEFAULT_CATEGORIES, HOME_SLUG } from '../src/pages.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.dirname(here);
dotenv.config({ path: path.join(project, '.env'), quiet: true });

const SRC = path.resolve(process.argv[2] ?? path.join(project, 'wiki-markdown'));
const OUT = path.resolve(process.argv[3] ?? path.join(here, 'site'));
const SITE = process.env.SITE_NAME ?? 'The Archive';

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const unesc = (s) =>
  s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e]);
const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
const plural = (n) => `${n} ${n === 1 ? 'page' : 'pages'}`;
const warnings = new Set();

// ---- Reading the markdown ----

function parseFile(rel) {
  const fail = (msg) => {
    throw new Error(`${rel}: ${msg}`);
  };
  const text = fs.readFileSync(path.join(SRC, rel), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/.exec(text);
  if (!m) fail('no front matter (expected a block between --- lines at the top)');
  const fields = [];
  for (const line of m[1].split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const kv = /^([^\s:][^:]*):(?:\s+(.*))?$/.exec(line);
    if (!kv) fail(`cannot read front matter line: ${line}`);
    let value = (kv[2] ?? '').trim();
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        fail(`badly quoted front matter value: ${line}`);
      }
    } else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replace(/''/g, "'");
    fields.push([kv[1].trim(), value]);
  }
  const take = (key) => fields.find(([k]) => k.toLowerCase() === key)?.[1].trim() ?? '';
  const title = take('title');
  const slug = slugify(title);
  if (!slug) fail('needs a title in its front matter');
  return {
    rel,
    title,
    slug,
    category: take('category'),
    // Anything besides title and category is a quick fact for the side box.
    facts: fields.filter(([k, v]) => v && !['title', 'category'].includes(k.toLowerCase())),
    body: text.slice(m[0].length),
  };
}

const files = fs
  .readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => path.relative(SRC, path.join(d.parentPath ?? d.path, d.name)).split(path.sep).join('/'))
  .filter((rel) => !rel.split('/').some((part) => part.startsWith('.')));
const assets = files.filter((f) => !/\.md$/i.test(f));
const pages = files.filter((f) => /\.md$/i.test(f)).map(parseFile).sort(byTitle);
if (!pages.length) throw new Error(`No markdown files found in ${SRC}`);

const bySlug = new Map();
for (const p of pages) {
  const key = p.slug.toLowerCase();
  if (bySlug.has(key)) throw new Error(`${p.rel} and ${bySlug.get(key).rel} have the same title`);
  bySlug.set(key, p);
}
const find = (slug) => bySlug.get(String(slug).toLowerCase());
const byRel = new Map(pages.map((p) => [p.rel, p]));
const exists = (slug) => !!find(slug);
const fact = (p, key) => p.facts.find(([k]) => k.toLowerCase() === key)?.[1] ?? '';

// Categories, keyed case-insensitively. "Meta" gets a page but stays out of the menus.
const categories = new Map(DEFAULT_CATEGORIES.map((name) => [name.toLowerCase(), { name, pages: [] }]));
for (const p of pages) {
  if (!p.category) continue;
  const key = p.category.toLowerCase();
  if (!categories.has(key)) categories.set(key, { name: p.category, pages: [] });
  categories.get(key).pages.push(p);
}
const categoryFiles = new Set();
for (const c of categories.values()) {
  c.slug = slugify(c.name);
  const key = c.slug.toLowerCase();
  if (!key || categoryFiles.has(key)) throw new Error(`Category "${c.name}" needs a more distinct name`);
  categoryFiles.add(key);
}
const navCategories = [...categories.values()].filter((c) => c.name.toLowerCase() !== 'meta');

const linksFrom = new Map(
  pages.map((p) => [p, new Set(extractLinks([p.body, ...p.facts.map((f) => f[1])].join('\n')).map(find))]),
);
const backlinksTo = (page) => pages.filter((p) => p !== page && linksFrom.get(p).has(page));

// ---- Links. `root` is '' for pages at the top of the site and '../' for those one folder down. ----

const pageHref = (root, p) => `${root}wiki/${encodeURIComponent(p.slug)}.html`;
const catHref = (root, c) => `${root}category/${encodeURIComponent(c.slug)}.html`;

// Map a URL written for the live wiki, or relative to the markdown file, onto the static site.
// Returns null when it points at a wiki page that does not exist.
function resolveUrl(url, page, root) {
  if (!url || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(url)) return url;
  const [, rawPath, suffix] = /^([^?#]*)(.*)$/s.exec(url);
  const p = decode(rawPath);

  const wiki = /^\/wiki\/([^/]+)\/?$/.exec(p);
  if (wiki) {
    const target = find(wiki[1]);
    return target ? pageHref(root, target) + suffix : null;
  }
  const cat = /^\/category\/([^/]+)\/?$/.exec(p);
  if (cat && categories.has(cat[1].toLowerCase())) return catHref(root, categories.get(cat[1].toLowerCase())) + suffix;
  if (p === '/') return `${root}index.html${suffix}`;
  if (/^\/(pages|categories|timeline|search)$/.test(p)) return `${root}${p.slice(1)}.html${suffix}`;

  const rel = p.startsWith('/') ? p.slice(1) : path.posix.join(path.posix.dirname(page.rel), p);
  if (byRel.has(rel)) return pageHref(root, byRel.get(rel)) + suffix;
  if (!assets.includes(rel)) warnings.add(`${page.rel}: "${url}" points to a file that isn't there`);
  return root + encodePath(rel) + suffix;
}

// The HTML is already sanitized, so attributes are double-quoted and contain no raw < or >.
const localize = (html, page, root) =>
  html.replace(/<[a-z][^>]*>/gi, (tag) =>
    tag.replace(/ (href|src)="([^"]*)"/g, (_, attr, value) => {
      const url = resolveUrl(unesc(value), page, root);
      return url === null ? '' : ` ${attr}="${esc(url)}"`;
    }),
  );

// ---- Templates, matching the markup in views/ so public/style.css applies unchanged ----

function layout(root, title, main) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title ? `${title} · ${SITE}` : SITE)}</title>
  <link rel="stylesheet" href="${root}style.css">
  <script src="${root}search-index.js" defer></script>
  <script src="${root}site.js" defer></script>
</head>
<body data-root="${root}">
<a class="skip" href="#content">Skip to content</a>
<header class="topbar">
  <a class="brand" href="${root}index.html"><span class="brand-mark" aria-hidden="true">❦</span>${esc(SITE)}</a>
  <form class="search" action="${root}search.html" method="get" role="search">
    <input type="search" name="q" placeholder="Search the wiki…" aria-label="Search the wiki">
    <input type="hidden" name="go" value="">
  </form>
</header>
<div class="shell">
  <aside class="sidebar" aria-label="Wiki navigation">
    <nav>
      <h2>Explore</h2>
      <ul>
        <li><a href="${root}index.html">Home</a></li>
        <li><a href="${root}timeline.html">Timeline</a></li>
        <li><a href="${root}pages.html">All pages</a></li>
        <li><a href="${root}pages.html" data-random>Random page</a></li>
      </ul>
      <h2>Categories</h2>
      <ul>
${navCategories.map((c) => `        <li><a href="${catHref(root, c)}">${esc(c.name)}</a> <span class="count">${c.pages.length}</span></li>`).join('\n')}
      </ul>
    </nav>
  </aside>
  <main id="content" class="content">
${main}
  </main>
</div>
<footer class="footer">
  <p>${esc(SITE)} · <a href="${root}categories.html">Categories</a> · <a href="${root}timeline.html">Timeline</a></p>
</footer>
</body>
</html>
`;
}

function infobox(p, root) {
  if (!p.facts.length) return '';
  const isImage = ([k]) => k.toLowerCase() === 'image';
  const images = p.facts.filter(isImage).map(([, v]) =>
    `<img class="infobox-image" src="${esc(resolveUrl(v, p, root) ?? '')}" alt="${esc(p.title)}">`);
  const rows = p.facts.filter((f) => !isImage(f)).map(([k, v]) =>
    `<dt>${esc(k)}</dt><dd>${localize(renderInline(v, { exists }), p, root)}</dd>`);
  return `<aside class="infobox" aria-label="Quick facts">
<div class="infobox-title">${esc(p.title)}</div>
${images.join('\n')}
<dl>${rows.join('\n')}</dl>
</aside>`;
}

function wikiPage(p, root) {
  const { html, headings } = render(p.body, { exists });
  const category = categories.get(p.category.toLowerCase());
  const backlinks = backlinksTo(p);
  return `<article class="page">
<header class="page-head">
${category ? `<a class="tag" href="${catHref(root, category)}">${esc(category.name)}</a>` : ''}
<h1>${esc(p.title)}</h1>
</header>
${infobox(p, root)}
${headings.length >= 3 ? `<nav class="toc" aria-label="Contents"><strong>Contents</strong><ol>
${headings.map((h) => `<li class="toc-${h.depth}"><a href="#${esc(h.id)}">${sanitize(h.text)}</a></li>`).join('\n')}
</ol></nav>` : ''}
<div class="prose">
${localize(html, p, root).trim() || '<p class="muted">This page is empty.</p>'}
</div>
${backlinks.length ? `<section class="backlinks"><h2>What links here</h2><ul>
${backlinks.map((b) => pageItem(b, root)).join('\n')}
</ul></section>` : ''}
</article>`;
}

const pageItem = (p, root) =>
  `<li><a href="${pageHref(root, p)}">${esc(p.title)}</a>${p.category ? ` <span class="muted">· ${esc(p.category)}</span>` : ''}</li>`;

const excerptHtml = (p) => {
  const text = excerpt(p.body);
  return text ? `<p class="muted">${esc(text)}</p>` : '';
};

const cards = (root) => navCategories.map((c) =>
  `<a class="card" href="${catHref(root, c)}"><span class="card-title">${esc(c.name)}</span><span class="muted">${plural(c.pages.length)}</span></a>`).join('\n');

function homePage() {
  const home = find(HOME_SLUG);
  return `<article class="page home">
${home ? `<header class="page-head"><h1>${esc(home.title)}</h1></header>
${infobox(home, '')}
<div class="prose">${localize(render(home.body, { exists }).html, home, '')}</div>` : `<h1>Welcome to ${esc(SITE)}</h1>`}
<section>
<h2>Explore the world</h2>
<div class="cards">
${cards('')}
<a class="card" href="timeline.html"><span class="card-title">Timeline</span><span class="muted">Events in order</span></a>
</div>
</section>
</article>`;
}

function categoryPage(c, root) {
  const items = c.pages.map((p) => `<li><a href="${pageHref(root, p)}">${esc(p.title)}</a>${excerptHtml(p)}</li>`);
  return `<article class="page">
<header class="page-head"><span class="tag">Category</span><h1>${esc(c.name)}</h1></header>
${items.length ? `<ul class="entries">\n${items.join('\n')}\n</ul>` : '<p class="muted">No pages here yet.</p>'}
</article>`;
}

function allPages() {
  const letters = new Map();
  for (const p of pages) {
    const l = [...p.title][0].toUpperCase();
    letters.set(l, [...(letters.get(l) ?? []), p]);
  }
  return `<article class="page">
<header class="page-head"><h1>All pages</h1></header>
${[...letters].map(([l, ps]) => `<h2 class="letter">${esc(l)}</h2><ul class="columns">\n${ps.map((p) => pageItem(p, '')).join('\n')}\n</ul>`).join('\n')}
</article>`;
}

function timelinePage() {
  const order = (p) => {
    const n = parseFloat(fact(p, 'order'));
    return Number.isFinite(n) ? n : Infinity;
  };
  const events = [...categories.get('events').pages].sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    if (x !== y) return x - y;
    return fact(a, 'date').localeCompare(fact(b, 'date'), undefined, { numeric: true }) || byTitle(a, b);
  });
  return `<article class="page">
<header class="page-head"><h1>Timeline</h1></header>
${events.length ? `<ol class="timeline">
${events.map((e) => `<li><div class="when">${esc(fact(e, 'date') || '—')}</div><div class="what"><a href="${pageHref('', e)}">${esc(e.title)}</a>${excerptHtml(e)}</div></li>`).join('\n')}
</ol>` : '<p>No events yet.</p>'}
</article>`;
}

const searchPage = `<article class="page">
<h1>Search</h1>
<form action="search.html" method="get" class="row">
<input class="grow" type="search" name="q" aria-label="Search terms" autofocus>
<button class="btn">Search</button>
</form>
<noscript><p class="alert">Search needs JavaScript.</p></noscript>
<p class="muted" id="search-count" role="status"></p>
<ul class="entries" id="search-results"></ul>
</article>`;

// excerpt() drops spoilers, so hidden text never reaches the index. It also drops headings; keep those.
const plainText = (md) => excerpt(md.replace(/^#+\s+/gm, ''), Infinity);
const searchIndex = pages.map((p) => ({
  title: p.title,
  category: p.category,
  url: pageHref('', p),
  text: [plainText(p.body), ...p.facts.filter(([k]) => k.toLowerCase() !== 'image').map(([k, v]) => `${k} ${plainText(v)}`)]
    .filter(Boolean).join(' · '),
}));

// ---- Writing. Everything is rendered first, so a failed build leaves the old site alone. ----

const output = new Map([
  ['index.html', layout('', null, homePage())],
  ['pages.html', layout('', 'All pages', allPages())],
  ['categories.html', layout('', 'Categories', `<article class="page">\n<h1>Categories</h1>\n<div class="cards">\n${cards('')}\n</div>\n</article>`)],
  ['timeline.html', layout('', 'Timeline', timelinePage())],
  ['search.html', layout('', 'Search', searchPage)],
  ['search-index.js', `window.WIKI_PAGES = ${JSON.stringify(searchIndex, null, 1)};\n`],
]);
for (const p of pages) output.set(`wiki/${p.slug}.html`, layout('../', p.title, wikiPage(p, '../')));
for (const c of categories.values()) output.set(`category/${c.slug}.html`, layout('../', c.name, categoryPage(c, '../')));

// Only ever delete a folder that a previous build made.
if (fs.existsSync(OUT) && fs.readdirSync(OUT).length && !fs.existsSync(path.join(OUT, 'search-index.js'))) {
  throw new Error(`${OUT} has files in it that this script didn't create; choose an empty folder`);
}
fs.rmSync(OUT, { recursive: true, force: true });
for (const rel of assets) {
  fs.mkdirSync(path.dirname(path.join(OUT, rel)), { recursive: true });
  fs.copyFileSync(path.join(SRC, rel), path.join(OUT, rel));
}
for (const [rel, text] of output) {
  fs.mkdirSync(path.dirname(path.join(OUT, rel)), { recursive: true });
  fs.writeFileSync(path.join(OUT, rel), text);
}
fs.copyFileSync(path.join(project, 'public/style.css'), path.join(OUT, 'style.css'));
fs.copyFileSync(path.join(here, 'site.js'), path.join(OUT, 'site.js'));

for (const w of warnings) console.warn(`Warning: ${w}`);
console.log(`Built ${plural(pages.length)} and ${assets.length} other files. Open ${path.join(OUT, 'index.html')}`);
