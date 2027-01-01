// Browser behavior for the static wiki: spoilers, the random page link and search.
// Runs from file://, so page data comes from search-index.js (window.WIKI_PAGES), not fetch.
(() => {
  const root = document.body.dataset.root;
  const pages = window.WIKI_PAGES || [];

  // --- Spoilers: click or Enter/Space to reveal ---
  const reveal = (el) => {
    el.classList.add('revealed');
    for (const a of ['role', 'tabindex', 'aria-label']) el.removeAttribute(a);
  };
  document.addEventListener('click', (e) => {
    const s = e.target.closest('.spoiler:not(.revealed)');
    if (s) {
      e.preventDefault();
      reveal(s);
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.spoiler:not(.revealed)')) {
      e.preventDefault();
      reveal(e.target);
    }
  });

  // --- Random page (without JavaScript the link goes to All pages) ---
  document.querySelector('[data-random]').addEventListener('click', (e) => {
    const choices = pages.filter((p) => p.title !== 'Home');
    if (!choices.length) return;
    e.preventDefault();
    location.href = root + choices[Math.floor(Math.random() * choices.length)].url;
  });

  // --- Search ---
  const results = document.getElementById('search-results');
  if (!results) return;
  const params = new URLSearchParams(location.search);
  const query = (params.get('q') || '').trim();
  document.querySelectorAll('input[name="q"]').forEach((i) => (i.value = query));
  if (!query) return;

  // Ignore case and accents.
  const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = (s) => [...s.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((m) => ({ at: m.index, raw: m[0], key: fold(m[0]) }));

  // The top-bar search jumps straight to a page with exactly that title.
  const exact = pages.find((p) => fold(p.title) === fold(query));
  if (exact && params.has('go')) return location.replace(root + exact.url);

  const terms = words(query).slice(0, 8).map((w) => w.key);
  const hit = (w) => terms.some((t) => w.key.startsWith(t));
  const found = [];
  for (const page of terms.length ? pages : []) {
    const title = words(page.title);
    const text = words(page.text);
    if (!terms.every((t) => [...title, ...text].some((w) => w.key.startsWith(t)))) continue;
    found.push({ page, text, score: title.filter(hit).length * 8 + text.filter(hit).length });
  }
  found.sort((a, b) => b.score - a.score);

  document.title = `Search: ${query} · ${document.title.split(' · ').slice(1).join(' · ')}`;
  document.getElementById('search-count').textContent =
    `${found.length} ${found.length === 1 ? 'result' : 'results'} for “${query}”`;

  // About 18 words around the first match, with matches highlighted.
  const snippet = (page, text) => {
    const p = document.createElement('p');
    p.className = 'snippet';
    if (!text.length) return p;
    const from = Math.max(0, text.findIndex(hit) - 6);
    const shown = text.slice(from, from + 18);
    const last = shown[shown.length - 1];
    let pos = from ? shown[0].at : 0;
    if (from) p.append('…');
    for (const w of shown.filter(hit)) {
      const mark = document.createElement('mark');
      mark.textContent = w.raw;
      p.append(page.text.slice(pos, w.at), mark);
      pos = w.at + w.raw.length;
    }
    const more = from + 18 < text.length;
    p.append(page.text.slice(pos, more ? last.at + last.raw.length : undefined), more ? '…' : '');
    return p;
  };

  for (const { page, text } of found) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = root + page.url;
    a.textContent = page.title;
    li.append(a);
    if (page.category) {
      const cat = document.createElement('span');
      cat.className = 'muted';
      cat.textContent = ` · ${page.category}`;
      li.append(cat);
    }
    li.append(snippet(page, text));
    results.append(li);
  }
})();
