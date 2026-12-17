// Streaming-style front end: shelves, billboard, detail view, search, downloads and library.
// All server-provided text is inserted with textContent, never as HTML.
(() => {
  const { ipcRenderer, shell } = require('electron');

  const PAGES = ['home', 'movies', 'series', 'games', 'software'];
  const LABELS = { movies: 'Movies', series: 'Series & Shows', games: 'Games', software: 'Software', mixed: 'More to explore' };
  const ACTIVE = ['queued', 'downloading', 'unpacking', 'scanning'];

  let rows = [];
  let scanned = false;
  let lists = { myList: [], recent: [] };
  const sourceCache = new Map();
  const infoCache = new Map();
  let page = 'home';
  let renderToken = 0;

  const $ = (id) => document.getElementById(id);

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, val] of Object.entries(props || {})) {
      if (val === undefined || val === null || val === false) continue;
      if (key.startsWith('on')) el.addEventListener(key.slice(2), val);
      else if (key === 'class') el.className = val;
      else if (key in el) el[key] = val;
      else el.setAttribute(key, val);
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  const toast = (title, message, type) => window.showToast(title, message, type);
  const cssUrl = (u) => `url("${String(u).replace(/["\\\n\r]/g, (c) => encodeURIComponent(c))}")`;
  const titleOf = (item) => item.cleanTitle || item.name || 'Untitled';
  const sizeToBytes = (text) => {
    const m = String(text || '').match(/([\d.]+)\s*(TB|GB|MB|KB|T|G|M|K|B)\b/i);
    if (!m) return 0;
    return parseFloat(m[1]) * ({ T: 1024 ** 4, G: 1024 ** 3, M: 1024 ** 2, K: 1024, B: 1 }[m[2][0].toUpperCase()]);
  };
  const humanSize = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

  // Keep only a few requests in flight so a big server is not flooded
  function limiter(max) {
    let active = 0;
    const queue = [];
    const next = () => {
      if (active >= max || !queue.length) return;
      active++;
      const { job, resolve } = queue.shift();
      job().then(resolve, (e) => resolve({ success: false, error: e.message })).finally(() => { active--; next(); });
    };
    return (job) => new Promise((resolve) => { queue.push({ job, resolve }); next(); });
  }
  const listLimit = limiter(4);
  const posterLimit = limiter(4);

  function loadSource(row) {
    if (!sourceCache.has(row.url)) {
      const promise = listLimit(() => ipcRenderer.invoke('browse-catalog-source', { url: row.url, options: {} })).then((res) => {
        if (!res.success) { sourceCache.delete(row.url); return res; }
        res.items = res.items.map((i) => ({
          ...i,
          category: row.category !== 'mixed' ? row.category : i.category,
          sourceName: row.source,
          skipSsl: !!(res.skipSsl || row.skipSsl)
        }));
        return res;
      });
      sourceCache.set(row.url, promise);
    }
    return sourceCache.get(row.url);
  }

  function inspect(url) {
    if (!infoCache.has(url)) {
      infoCache.set(url, ipcRenderer.invoke('inspect-catalog-folder', url).then((info) => {
        if (!info || !info.success) infoCache.delete(url);
        return info;
      }));
    }
    return infoCache.get(url);
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const load = entry.target.lazyLoad;
      delete entry.target.lazyLoad;
      if (load) load();
    }
  }, { rootMargin: '300px' });
  const lazy = (el, load) => { el.lazyLoad = load; observer.observe(el); };

  // ---------- online details ----------
  const metaMemo = new Map();
  const metaLimit = limiter(3);
  function details(item) {
    if (!item.category || item.category === 'mixed') return Promise.resolve({ found: false });
    const key = `${item.category}|${titleOf(item)}|${item.year || ''}`;
    if (!metaMemo.has(key)) {
      metaMemo.set(key, metaLimit(() => ipcRenderer.invoke('get-metadata', { title: titleOf(item), year: item.year, category: item.category }))
        .then((info) => {
          if (!info || info.off || info.offline || info.success === false) metaMemo.delete(key);
          return info || { found: false };
        }));
    }
    return metaMemo.get(key);
  }

  // ---------- cards & shelves ----------
  function card(item, index = 0) {
    const art = h('div', { class: 'nf-art' }, h('span', { class: 'nf-art-title' }, titleOf(item)));
    const badge = (item.quality || item.year || '').split(' ')[0];
    if (badge) art.append(h('span', { class: 'nf-badge' }, badge));
    const rating = h('span', { class: 'nf-hover-rating' });
    art.append(h('span', { class: 'nf-hover', 'aria-hidden': 'true' },
      h('span', { class: 'nf-hover-play' }, ['games', 'software'].includes(item.category) ? '⬇' : '▶'),
      h('strong', {}, titleOf(item)),
      h('span', {}, [item.year, item.quality, item.sizeText].filter(Boolean).join(' • ')),
      rating));
    const el = h('button', { type: 'button', class: 'nf-card', title: item.name, onclick: () => openDetail(item) },
      art,
      h('span', { class: 'nf-card-title' }, titleOf(item)),
      h('span', { class: 'nf-card-sub' }, [item.year, item.sizeText || item.sourceName].filter(Boolean).join(' • ')));
    el.style.setProperty('--i', Math.min(index, 12));
    lazy(el, async () => {
      const info = item.isDir ? await posterLimit(() => inspect(item.url)) : null;
      const local = info && info.posterUrl;
      if (local) setPoster(art, local);
      const meta = await details(item);
      if (!meta.found) return;
      rating.textContent = [meta.rating && `★ ${meta.rating}`, (meta.genres || []).slice(0, 2).join(', ')].filter(Boolean).join('  ');
      if (!local && meta.poster) setPoster(art, meta.poster);
    });
    return el;
  }

  function setPoster(art, url) {
    const img = h('img', { alt: '', loading: 'lazy' });
    img.addEventListener('load', () => art.classList.add('has-poster'));
    img.addEventListener('error', () => img.remove());
    img.src = url;
    art.prepend(img);
  }

  function track(cards) {
    const strip = h('div', { class: 'nf-strip' }, cards);
    const move = (dir) => strip.scrollBy({ left: dir * strip.clientWidth * 0.85, behavior: 'smooth' });
    return h('div', { class: 'nf-track' },
      h('button', { type: 'button', class: 'nf-arrow left', 'aria-label': 'Scroll left', onclick: () => move(-1) }, '‹'),
      strip,
      h('button', { type: 'button', class: 'nf-arrow right', 'aria-label': 'Scroll right', onclick: () => move(1) }, '›'));
  }

  function shelf(title, items) {
    return h('section', { class: 'nf-row nf-shown' }, h('h3', {}, title), track(items.map(card)));
  }

  function remoteShelf(row, onItems) {
    const seeAll = h('button', { type: 'button', class: 'nf-see-all' }, 'See all ›');
    const body = h('div', { class: 'nf-track' }, h('div', { class: 'nf-strip' },
      Array.from({ length: 8 }, () => h('div', { class: 'nf-card nf-skeleton' }, h('div', { class: 'nf-art' })))));
    const section = h('section', { class: 'nf-row' }, h('h3', {}, row.title, h('small', {}, row.source), seeAll), body);
    seeAll.addEventListener('click', () => openFolderGrid(row));
    lazy(section, async () => {
      section.classList.add('nf-shown');
      const res = await loadSource(row);
      if (!res.success || !res.items.length) { section.remove(); return; }
      body.replaceWith(track(res.items.slice(0, 40).map(card)));
      if (onItems) onItems(res.items);
    });
    return section;
  }

  // ---------- billboard ----------
  let billboardTimer = null;
  const SLIDE_MS = 8000;

  async function fillBillboard(holder, items, token) {
    if (holder.dataset.filling) return;
    holder.dataset.filling = '1';
    let fallback = null;
    for (const item of items.slice(0, 10)) {
      const info = item.isDir ? await posterLimit(() => inspect(item.url)) : null;
      const meta = await details(item);
      if (token !== renderToken) return;
      const slide = { item, meta: meta.found ? meta : {}, poster: (info && info.posterUrl) || meta.poster };
      if (!slide.poster && !slide.meta.backdrop) { fallback = fallback || slide; continue; }
      addSlide(holder, slide);
      if (holder.querySelectorAll('.nf-slide').length >= 5) break;
    }
    if (!holder.querySelector('.nf-slide') && fallback) addSlide(holder, fallback);
  }

  function addSlide(holder, { item, meta, poster }) {
    const isVideo = ['movies', 'series'].includes(item.category);
    const art = h('div', { class: `nf-slide-art ${meta.backdrop && isVideo ? 'wide' : 'tall'}` });
    const image = meta.backdrop && isVideo ? meta.backdrop : (poster || meta.backdrop);
    if (image) art.style.setProperty('--art', cssUrl(image));
    const slide = h('div', { class: 'nf-slide' }, art,
      h('div', { class: 'nf-billboard-text' },
        h('h2', {}, titleOf(item)),
        h('p', { class: 'nf-billboard-meta' }, [meta.rating && `★ ${meta.rating}`, item.year || meta.year, item.quality, (meta.genres || []).slice(0, 3).join(' · '), item.sourceName].filter(Boolean).join('   ')),
        meta.overview && h('p', { class: 'nf-billboard-story' }, meta.overview),
        h('div', { class: 'nf-actions' },
          h('button', { type: 'button', class: 'nf-btn primary', onclick: () => (isVideo ? quickPlay(item) : openDetail(item)) }, isVideo ? '▶  Play' : '⬇  Get it'),
          h('button', { type: 'button', class: 'nf-btn', onclick: () => openDetail(item) }, 'ⓘ  More Info'))));
    holder.classList.add('filled');
    let dots = holder.querySelector('.nf-dots');
    if (!dots) { dots = h('div', { class: 'nf-dots' }); holder.append(dots); }
    holder.insertBefore(slide, dots);
    const index = holder.querySelectorAll('.nf-slide').length - 1;
    dots.append(h('button', { type: 'button', 'aria-label': `Show title ${index + 1}`, onclick: () => showSlide(holder, index) }));
    if (index === 0) showSlide(holder, 0);
  }

  function showSlide(holder, index) {
    holder.querySelectorAll('.nf-slide').forEach((s, i) => {
      s.classList.toggle('on', i === index);
      s.inert = i !== index;
    });
    holder.querySelectorAll('.nf-dots button').forEach((d, i) => d.classList.toggle('on', i === index));
    holder.dataset.index = index;
    clearTimeout(billboardTimer);
    billboardTimer = setTimeout(function advance() {
      if (!holder.isConnected) return;
      const total = holder.querySelectorAll('.nf-slide').length;
      // Wait while the person is reading it or looking at something else
      if (holder.matches(':hover') || document.hidden || $('nf-overlay').classList.contains('open') || total < 2) {
        billboardTimer = setTimeout(advance, 2000);
        return;
      }
      showSlide(holder, (Number(holder.dataset.index) + 1) % total);
    }, SLIDE_MS);
  }

  // ---------- pages ----------
  function emptyState() {
    return h('div', { class: 'nf-welcome' },
      h('h1', {}, scanned ? 'No server answered' : 'Set up your BDIX servers in one tap'),
      h('p', {}, scanned
        ? 'Turn off any VPN, check that you are on your ISP connection, or add your ISP\'s server address below.'
        : 'ANTI checks its server directory on your internet connection and adds every one that works.'),
      h('button', { type: 'button', class: 'nf-btn primary big', onclick: runSetup }, scanned ? 'Scan again' : '⚡ One-Tap Setup'),
      addressBox());
  }

  function addressBox() {
    const input = h('textarea', { rows: 2, placeholder: 'Have another address? Paste one or more, e.g. 10.16.100.244 or ftp://10.5.1.1', id: 'nf-address-input' });
    const out = h('div', { class: 'nf-address-result' });
    const button = h('button', { type: 'button', class: 'nf-btn' }, 'Add');
    button.addEventListener('click', async () => {
      if (!input.value.trim()) return;
      button.disabled = true;
      out.textContent = 'Checking…';
      const res = await ipcRenderer.invoke('add-addresses', input.value);
      button.disabled = false;
      if (!res.success) { out.textContent = res.error; return; }
      const lines = [];
      if (res.added.length) lines.push(`Added: ${res.added.join(', ')}`);
      if (res.existing.length) lines.push(`Already set up: ${res.existing.join(', ')}`);
      for (const f of res.failed) lines.push(`${f.url}: ${f.reason}`);
      out.textContent = lines.join('\n') || 'Nothing to add.';
      if (res.added.length) input.value = '';
      // The page redraws once a server is added, so repeat the outcome as a notification
      toast(res.added.length ? 'Server added' : 'No new server added', lines.join(' • '), res.added.length ? 'success' : 'error');
    });
    return h('div', { class: 'nf-address' }, input, button, out);
  }

  async function renderPage(name) {
    page = name;
    const token = ++renderToken;
    clearTimeout(billboardTimer);
    const root = $(`content-${name}`);
    const data = await ipcRenderer.invoke('get-home-rows');
    if (token !== renderToken) return;
    rows = data.rows;
    scanned = data.scanned;
    lists = await ipcRenderer.invoke('get-user-lists');
    if (token !== renderToken) return;
    root.replaceChildren();

    const mine = rows.filter((r) => name === 'home' || r.category === name || r.category === 'mixed');
    const shown = scanned ? mine : mine.filter((r) => r.source === 'My Remotes' || r.source === 'My Saved Servers');

    if (name === 'home' && lists.recent.length) root.append(shelf('Continue Watching', lists.recent));
    const myList = lists.myList.filter((i) => name === 'home' || i.category === name);
    if (myList.length) root.append(shelf('My List', myList));

    if (!shown.length) {
      root.prepend(emptyState());
      return;
    }
    const billboard = h('div', { class: 'nf-billboard' });
    root.prepend(billboard);

    const order = ['movies', 'series', 'games', 'software', 'mixed'];
    const sorted = [...shown].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
    // Show all available shelves on every tab including home
    const visible = sorted;
    let lastCategory = '';
    visible.forEach((row) => {
      if (name === 'home' && row.category !== lastCategory) {
        lastCategory = row.category;
        root.append(h('h2', { class: 'nf-section' }, LABELS[row.category]));
      }
      root.append(remoteShelf(row, (items) => fillBillboard(billboard, items, token)));
    });
  }

  // ---------- overlay ----------
  let closeTimer = null;
  function openOverlay(className, content) {
    clearTimeout(closeTimer);
    const overlay = $('nf-overlay');
    overlay.classList.remove('closing');
    const box = h('div', { class: `nf-modal ${className}` },
      h('button', { type: 'button', class: 'nf-close', 'aria-label': 'Close', onclick: closeOverlay }, '✕'),
      content);
    overlay.replaceChildren(box);
    overlay.classList.add('open');
    overlay.scrollTop = 0;
    return box;
  }

  function closeOverlay() {
    const overlay = $('nf-overlay');
    if (!overlay.classList.contains('open') || overlay.classList.contains('closing')) return;
    overlay.classList.add('closing');
    closeTimer = setTimeout(() => {
      overlay.classList.remove('open', 'closing');
      overlay.replaceChildren();
    }, 180);
  }

  function grid(items) {
    return h('div', { class: 'nf-grid' }, items.map(card));
  }

  async function openFolderGrid(row, back) {
    const body = h('div', { class: 'nf-modal-body' }, h('div', { class: 'loading-state' }, h('div', { class: 'spinner' })));
    const box = openOverlay('wide', body);
    const res = await loadSource(row);
    if (!box.isConnected) return;
    if (!res.success) { body.replaceChildren(h('p', {}, `Could not open this folder: ${res.error}`)); return; }
    const holder = h('div');
    const filter = h('input', { type: 'search', placeholder: 'Filter this folder…' });
    const draw = () => {
      const q = filter.value.trim().toLowerCase();
      const items = q ? res.items.filter((i) => `${i.name} ${i.year}`.toLowerCase().includes(q)) : res.items;
      holder.replaceChildren(grid(items.slice(0, 300)),
        ...(items.length > 300 ? [h('p', { class: 'nf-muted' }, `Showing 300 of ${items.length}. Type to narrow down.`)] : []));
    };
    filter.addEventListener('input', draw);
    const groups = (res.subGroups || []).map((g) => h('button', {
      type: 'button', class: 'nf-chip', onclick: () => openFolderGrid({ ...row, url: g.url, title: g.name }, row)
    }, g.name));
    body.replaceChildren(
      h('div', { class: 'nf-grid-head' },
        back && h('button', { type: 'button', class: 'nf-btn small', onclick: () => openFolderGrid(back) }, '‹ Back'),
        h('h2', {}, row.title), filter),
      h('div', { class: 'nf-chips' }, groups), holder);
    draw();
  }

  // ---------- watching ----------
  async function saveLists() {
    await ipcRenderer.invoke('set-user-lists', lists);
  }

  const slim = (item) => ({
    name: item.name, cleanTitle: item.cleanTitle, year: item.year, quality: item.quality, url: item.url,
    isDir: item.isDir, category: item.category, sourceName: item.sourceName, skipSsl: item.skipSsl, sizeText: item.sizeText
  });

  async function play(item, videos, index = 0) {
    const target = videos ? videos[index].url : item.url;
    const next = videos ? videos.slice(index + 1).map((v) => v.url) : [];
    const res = await ipcRenderer.invoke('stream-direct-url', { url: target, skipSsl: item.skipSsl, next });
    if (!res.success) { toast('Could not play', res.error, 'error'); return; }
    toast('Playing', `${titleOf(item)} in ${res.player}`, 'success');
    lists.recent = [{ ...slim(item), lastFile: target }, ...lists.recent.filter((r) => r.url !== item.url)];
    await saveLists();
  }

  async function quickPlay(item) {
    if (!item.isDir) return play(item);
    const info = await inspect(item.url);
    if (info && info.success && info.videos.length) return play({ ...item, skipSsl: item.skipSsl || info.skipSsl }, info.videos);
    openDetail(item);
  }

  async function download(item, extra) {
    const res = await ipcRenderer.invoke('download-enqueue', {
      title: titleOf(item), url: item.url, isDir: !!item.isDir, skipSsl: item.skipSsl,
      kind: item.category === 'mixed' ? 'software' : item.category, scan: true, ...extra
    });
    if (res.success) toast('Added to Downloads', titleOf(item), 'info');
    else toast('Could not download', res.error, 'error');
  }

  // ---------- detail ----------
  function listButton(item) {
    const has = () => lists.myList.some((i) => i.url === item.url);
    const button = h('button', { type: 'button', class: 'nf-btn' }, has() ? '✓  My List' : '+  My List');
    button.addEventListener('click', async () => {
      lists.myList = has() ? lists.myList.filter((i) => i.url !== item.url) : [slim(item), ...lists.myList];
      button.textContent = has() ? '✓  My List' : '+  My List';
      button.classList.remove('nf-pop');
      void button.offsetWidth;
      button.classList.add('nf-pop');
      await saveLists();
    });
    return button;
  }

  const fileName = (url) => {
    const last = String(url || '').split(/[?#]/)[0].replace(/\/+$/, '').split('/').pop() || '';
    try { return decodeURIComponent(last); } catch (e) { return last; }
  };

  // What the file and folder names themselves say about quality and language
  function fileFacts(names) {
    const text = names.join(' ').replace(/[._]+/g, ' ');
    const found = (table) => table.filter(([, rx]) => rx.test(text)).map(([label]) => label).join(', ');
    return [
      ['Resolution', found([['4K', /\b(2160p|4k|uhd)\b/i], ['1080p', /\b1080p\b/i], ['720p', /\b720p\b/i], ['480p', /\b480p\b/i]])],
      ['Release', found([['BluRay', /\b(blu-?ray|brrip|bdrip)\b/i], ['WEB-DL', /\bweb-?dl\b/i], ['WEBRip', /\bweb-?rip\b/i], ['HDRip', /\bhdrip\b/i], ['HDTV', /\bhdtv\b/i], ['Camera copy', /\b(hdcam|camrip|hdts)\b/i]])],
      ['Video codec', found([['H.265', /\b(x265|h ?265|hevc)\b/i], ['H.264', /\b(x264|h ?264|avc)\b/i]])],
      ['Audio', found([['Dual audio', /\bdual( audio)?\b/i], ['Bangla', /\b(bangla|bengali)\b/i], ['Hindi', /\bhindi\b/i], ['English', /\benglish\b/i], ['Tamil', /\btamil\b/i], ['Telugu', /\btelugu\b/i], ['Korean', /\bkorean\b/i]])],
      ['Subtitles', /\b(esub|msub|subbed|subtitles?)\b/i.test(text) ? 'Mentioned in file name' : '']
    ];
  }

  const factRow = (label, value) => value && h('div', { class: 'nf-fact' }, h('span', {}, label), h('div', {}, value));

  function copyButton(text) {
    const button = h('button', { type: 'button', class: 'nf-btn small' }, 'Copy link');
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copied ✓';
      } catch (e) {
        toast('Could not copy', text, 'error');
      }
    });
    return button;
  }

  function openImage(shots, index) {
    const img = h('img', { alt: '' });
    let i = index;
    const show = (n) => {
      i = (n + shots.length) % shots.length;
      img.classList.remove('nf-pop');
      void img.offsetWidth;
      img.classList.add('nf-pop');
      img.src = shots[i].full;
    };
    const box = h('div', { class: 'nf-lightbox' },
      h('button', { type: 'button', class: 'nf-btn small', onclick: () => show(i - 1) }, '‹'),
      img,
      h('button', { type: 'button', class: 'nf-btn small', onclick: () => show(i + 1) }, '›'));
    box.addEventListener('click', (e) => { if (e.target === box) box.remove(); });
    $('nf-overlay').append(box);
    show(i);
  }

  async function openDetail(item) {
    const chips = h('div', { class: 'nf-tags' });
    const actions = h('div', { class: 'nf-actions' });
    const title = h('h2', {}, titleOf(item));
    const hero = h('div', { class: 'nf-detail-hero' }, h('div', { class: 'nf-hero-text' }, title, chips, actions));
    const story = h('div', { class: 'nf-story' });
    const content = h('div', { class: 'nf-content' }, h('div', { class: 'loading-state' }, h('div', { class: 'spinner' }), h('span', {}, 'Looking inside…')));
    const people = h('div', { class: 'nf-people' });
    const facts = h('div', { class: 'nf-facts' });
    const body = h('div', { class: 'nf-modal-body nf-columns' },
      h('div', { class: 'nf-main' }, story, content),
      h('aside', { class: 'nf-side' }, people, facts));
    const box = openOverlay('detail', [hero, body]);

    const chip = (text, cls = '') => h('span', { class: `nf-tag ${cls}` }, text);
    const basics = (meta) => chips.replaceChildren(...[
      meta.rating && chip(`★ ${meta.rating}`, 'gold'),
      (item.year || meta.year) && chip(item.year || meta.year),
      meta.runtime && chip(meta.runtime),
      item.quality && chip(item.quality, 'red'),
      item.sizeText && chip(item.sizeText),
      item.sourceName && chip(item.sourceName)
    ].filter(Boolean));
    basics({});

    const info = item.isDir ? await inspect(item.url) : null;
    if (!box.isConnected) return;
    if (item.isDir && (!info || !info.success)) {
      content.replaceChildren(h('p', {}, `Could not open this folder: ${(info && info.error) || 'no answer'}`));
      return;
    }
    const full = { ...item, skipSsl: item.skipSsl || !!(info && info.skipSsl) };
    if (info && info.posterUrl) hero.style.setProperty('--art', cssUrl(info.posterUrl));

    const isFile = !item.isDir;
    const videos = info ? info.videos : (/\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv|flv|mpg|mpeg)(\?|$)/i.test(item.url) ? [item] : []);
    const gameLike = ['games', 'software'].includes(item.category);
    const installable = info ? info.archives.length + info.installers.length : (isFile && !videos.length ? 1 : 0);
    const folders = info && !videos.length && !installable ? info.subFolders : [];
    const files = installable ? (info ? [...info.installers, ...info.archives, ...info.otherFiles] : [item]) : videos;
    const bytes = files.reduce((sum, f) => sum + sizeToBytes(f.sizeText), 0);
    const names = [item.name, ...files.map((f) => fileName(f.url) || f.name)];
    const formats = [...new Set(files.map((f) => (fileName(f.url).match(/\.([a-z0-9]{2,4})$/i) || [])[1]).filter(Boolean).map((x) => x.toUpperCase()))];
    const episodeRows = [];

    if (videos.length && !installable) {
      if (full.category !== 'series') full.category = videos.length > 1 ? 'series' : 'movies';
      const recent = lists.recent.find((r) => r.url === item.url);
      const resumeAt = recent ? Math.max(0, videos.findIndex((v) => v.url === recent.lastFile)) : 0;
      actions.replaceChildren(...[
        h('button', { type: 'button', class: 'nf-btn primary', onclick: () => play(full, videos, resumeAt) }, resumeAt ? `▶  Resume episode ${resumeAt + 1}` : '▶  Play'),
        videos.length === 1 && h('button', {
          type: 'button', class: 'nf-btn',
          onclick: () => download({ ...full, url: videos[0].url, isDir: false }, { expectedBytes: sizeToBytes(videos[0].sizeText) })
        }, '⬇  Download'),
        listButton(full)
      ].filter(Boolean));
      content.replaceChildren();
      if (videos.length > 1) {
        content.append(h('div', { class: 'nf-episodes' }, h('h3', {}, `Episodes (${videos.length})`),
          videos.map((v, i) => {
            const label = h('span', { class: 'nf-episode-name' }, v.name);
            const note = h('small', {});
            const thumb = h('span', { class: 'nf-thumb' }, '▶');
            const match = fileName(v.url).match(/s(\d{1,2})[ ._-]?e(\d{1,3})/i) || fileName(v.url).match(/\b(\d{1,2})x(\d{2,3})\b/);
            if (match) episodeRows.push({ key: `${+match[1]}x${+match[2]}`, label, note, thumb });
            const row = h('div', { class: `nf-episode ${recent && i === resumeAt ? 'current' : ''}` },
              h('button', { type: 'button', class: 'nf-episode-play', onclick: () => play(full, videos, i) },
                h('span', { class: 'nf-episode-num' }, i + 1), thumb, h('span', { class: 'nf-episode-text' }, label, note)),
              h('span', { class: 'nf-muted' }, v.sizeText || ''),
              h('button', {
                type: 'button', class: 'nf-icon', title: 'Download this episode',
                onclick: () => download({ ...full, url: v.url, isDir: false }, { expectedBytes: sizeToBytes(v.sizeText) })
              }, '⬇'));
            row.style.setProperty('--i', Math.min(i, 12));
            return row;
          })));
      }
    } else if (installable || (gameLike && !folders.length)) {
      if (!gameLike) full.category = 'software';
      const unpack = h('input', { type: 'checkbox', checked: !!(info && info.archives.length) });
      const clean = h('input', { type: 'checkbox' });
      const scan = h('input', { type: 'checkbox', checked: true });
      const check = (input, text) => h('label', { class: 'nf-check' }, input, text);
      actions.replaceChildren(
        h('button', {
          type: 'button', class: 'nf-btn primary',
          onclick: () => download(full, { unpack: unpack.checked, deleteArchives: clean.checked, scan: scan.checked, expectedBytes: bytes })
        }, '⬇  Download & Prepare'),
        listButton(full));
      content.replaceChildren(
        h('div', { class: 'nf-options' },
          check(unpack, 'Unpack archives automatically'),
          check(clean, 'Delete archive parts after unpacking'),
          check(scan, 'Virus scan with Windows Defender')),
        h('p', { class: 'nf-muted' }, 'When it finishes, open Downloads to install, create a shortcut or play.'),
        h('div', { class: 'nf-files' }, h('h3', {}, 'Files'), files.slice(0, 60).map((f) => h('div', {}, h('span', {}, f.name), h('span', { class: 'nf-muted' }, f.sizeText || '')))));
    } else {
      const children = folders.map((f) => ({ ...f, cleanTitle: f.name, category: item.category, sourceName: item.sourceName, skipSsl: full.skipSsl }));
      actions.replaceChildren(listButton(full));
      content.replaceChildren(children.length ? grid(children) : h('p', {}, 'Nothing playable or installable was found in this folder.'));
    }

    facts.replaceChildren(...[
      h('h4', {}, 'File details'),
      factRow('Server', item.sourceName),
      factRow('Files', files.length > 1 ? String(files.length) : ''),
      factRow('Total size', bytes > 0 ? humanSize(bytes) : item.sizeText),
      ...fileFacts(names).map(([label, value]) => factRow(label, value)),
      factRow('Format', formats.join(', ')),
      factRow('File name', files.length === 1 ? fileName(files[0].url) : ''),
      h('div', { class: 'nf-actions' }, copyButton(full.url))
    ].filter(Boolean));

    story.replaceChildren(h('p', { class: 'nf-muted nf-loading-line' }, 'Fetching story, rating and cast…'));
    const meta = await details(full);
    if (!box.isConnected) return;
    if (!meta.found) {
      const why = meta.off ? 'Online details are switched off in the ☰ menu.'
        : meta.offline ? 'Online details could not be loaded. Check your internet connection.'
          : 'No online details matched this title.';
      story.replaceChildren(h('p', { class: 'nf-muted' }, why));
      return;
    }
    basics(meta);
    const art = ['movies', 'series'].includes(full.category) ? meta.backdrop || (info && info.posterUrl) || meta.poster
      : meta.backdrop || (info && info.posterUrl);
    if (art) {
      hero.style.setProperty('--art', cssUrl(art));
      hero.classList.toggle('wide', art === meta.backdrop);
    }
    const shots = meta.screenshots || [];
    const requirements = (heading, list) => list && list.length > 0 && h('div', {}, h('h4', {}, heading), h('ul', {}, list.map((l) => h('li', {}, l))));
    story.replaceChildren(...[
      meta.overview && h('p', { class: 'nf-overview' }, meta.overview),
      shots.length > 0 && h('div', { class: 'nf-shots' }, shots.map((s, i) => h('button', { type: 'button', onclick: () => openImage(shots, i) }, h('img', { src: s.thumb, alt: `Screenshot ${i + 1}`, loading: 'lazy' })))),
      (meta.minimum || []).length > 0 && h('div', { class: 'nf-requirements' },
        requirements('Minimum requirements', meta.minimum), requirements('Recommended', meta.recommended)),
      h('p', { class: 'nf-muted' }, `Details from ${meta.source}, matched by title.`)
    ].filter(Boolean));

    const link = (text, url) => url && h('button', { type: 'button', class: 'nf-btn small', onclick: () => shell.openExternal(url) }, text);
    people.replaceChildren(...[
      factRow('Cast', (meta.cast || []).join(', ')),
      factRow('Director', (meta.director || []).join(', ')),
      factRow('Writer', (meta.writer || []).join(', ')),
      factRow('Genres', (meta.genres || []).join(', ')),
      factRow('Developer', (meta.developers || []).join(', ')),
      factRow('Publisher', (meta.publishers || []).join(', ')),
      factRow('Released', meta.released),
      factRow('Country', meta.country),
      factRow('Awards', meta.awards)
    ].filter(Boolean));
    const trailer = link('▷  Watch trailer', meta.trailerUrl);
    const page = link(`Open on ${meta.source}`, meta.pageUrl);
    for (const extra of [trailer, page]) if (extra) actions.append(extra);

    for (const row of episodeRows) {
      const ep = (meta.episodes || {})[row.key];
      if (!ep) continue;
      if (ep.name) row.label.textContent = `${row.key.replace(/^(\d+)x(\d+)$/, 'S$1 · E$2')}  ${ep.name}`;
      if (ep.overview) row.note.textContent = ep.overview;
      if (ep.thumbnail) {
        const img = h('img', { src: ep.thumbnail, alt: '', loading: 'lazy' });
        img.addEventListener('error', () => img.remove());
        row.thumb.append(img);
      }
    }
  }

  // ---------- search ----------
  let searchTimer = null;
  let searchToken = 0;
  let searchCategoryOnly = false;
  let indexStats = { totalTitles: 0, totalSources: 0, lastUpdated: null, crawling: false, progress: null };
  let activeSearchMetaEl = null;
  let lastSearchHadNoIndexHits = false;

  function timeAgo(ts) {
    if (!ts) return 'never';
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 60) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    return `${Math.floor(hr / 24)}d ago`;
  }

  function fillIndexMeta(el) {
    if (!el) return;
    if (indexStats.crawling && indexStats.progress) {
      const p = indexStats.progress;
      const count = (p.indexedTitles || indexStats.totalTitles || 0).toLocaleString();
      const where = p.currentSource ? ` • ${p.currentSource}` : '';
      el.replaceChildren(`Indexing… ${count} titles from ${p.doneSources}/${p.totalSources} servers${where}`);
      return;
    }
    if (indexStats.totalTitles > 0) {
      const rebuild = h('button', {
        type: 'button',
        class: 'nf-link-btn',
        onclick: async () => {
          indexStats = await ipcRenderer.invoke('index-rebuild');
          fillIndexMeta(el);
        }
      }, 'Rebuild');
      el.replaceChildren(
        `Indexed ${indexStats.totalTitles.toLocaleString()} titles • updated ${timeAgo(indexStats.lastUpdated)} • `,
        rebuild
      );
      return;
    }
    const build = h('button', {
      type: 'button',
      class: 'nf-link-btn',
      onclick: async () => {
        indexStats = await ipcRenderer.invoke('index-rebuild');
        fillIndexMeta(el);
      }
    }, 'Build index');
    el.replaceChildren('Search index is empty • ', build);
  }

  function updateSearchInputHint() {
    const input = $('nf-search');
    if (!input) return;
    if (indexStats.crawling && indexStats.progress) {
      const count = (indexStats.progress.indexedTitles || indexStats.totalTitles || 0).toLocaleString();
      input.title = `Indexing… ${count} titles (${indexStats.progress.doneSources}/${indexStats.progress.totalSources} servers)`;
    } else if (indexStats.totalTitles > 0) {
      input.title = `${indexStats.totalTitles.toLocaleString()} titles indexed`;
    } else {
      input.title = '';
    }
  }

  // Lightweight top-level fallback used only while the persistent index is empty or still building
  function liveSearch(query, token, holder, status, existingUrls) {
    const norm = (s) => String(s || '').toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const qNorm = norm(query);
    const seen = new Set(existingUrls || []);
    let pending = rows.length;
    const done = () => {
      if (token !== searchToken) return;
      status.textContent = seen.size
        ? `Showing ${seen.size} live match${seen.size === 1 ? '' : 'es'} while index finishes building…`
        : (indexStats.crawling ? 'No matches yet — still indexing your servers…' : 'No matches.');
    };
    if (!pending) { done(); return; }
    rows.forEach(async (row) => {
      const res = await loadSource(row);
      if (token !== searchToken) return;
      if (res.success && Array.isArray(res.items)) {
        for (const item of res.items) {
          if (seen.size >= 100) break;
          if (!seen.has(item.url) && norm(item.name).includes(qNorm)) {
            seen.add(item.url);
            holder.append(card(item));
          }
        }
      }
      if (--pending === 0) done();
    });
  }

  async function search(query) {
    const trimmed = query.trim();
    const token = ++searchToken;
    const results = $('content-search');
    if (trimmed.length < 2) {
      activeSearchMetaEl = null;
      if (results.classList.contains('active')) showTab(page);
      return;
    }
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c === results));

    const canFilterTab = PAGES.includes(page) && page !== 'home';
    const activeCategory = (canFilterTab && searchCategoryOnly) ? page : 'all';

    const metaEl = h('span', { class: 'nf-muted' });
    activeSearchMetaEl = metaEl;
    fillIndexMeta(metaEl);

    const filterChips = canFilterTab && h('span', { class: 'nf-chips' },
      h('button', {
        type: 'button',
        class: `nf-chip ${!searchCategoryOnly ? 'active' : ''}`,
        onclick: () => { searchCategoryOnly = false; search($('nf-search').value); }
      }, 'All'),
      h('button', {
        type: 'button',
        class: `nf-chip ${searchCategoryOnly ? 'active' : ''}`,
        onclick: () => { searchCategoryOnly = true; search($('nf-search').value); }
      }, LABELS[page] || page)
    );

    const status = h('p', { class: 'nf-muted' }, 'Searching…');
    const holder = h('div', { class: 'nf-grid' });
    results.replaceChildren(
      h('h2', { class: 'nf-section' }, `Results for “${trimmed}”`),
      h('div', { class: 'nf-search-meta' }, status, filterChips, metaEl),
      holder
    );

    const res = await ipcRenderer.invoke('search-index', {
      query: trimmed,
      category: activeCategory,
      limit: 100
    });
    if (token !== searchToken) return;
    if (res && res.stats) {
      indexStats = res.stats;
      fillIndexMeta(metaEl);
      updateSearchInputHint();
    }

    const items = (res && res.items) || [];
    const total = (res && res.total) || 0;

    if (items.length > 0) {
      lastSearchHadNoIndexHits = false;
      status.textContent = total > items.length
        ? `Showing top ${items.length} of ${total.toLocaleString()} matches`
        : `Found ${total.toLocaleString()} match${total === 1 ? '' : 'es'}`;
      holder.replaceChildren(...items.map((item, i) => card(item, i)));
      return;
    }

    lastSearchHadNoIndexHits = true;
    // Fall back to live top-level scan only when the index is empty or still actively crawling
    if (indexStats.totalTitles === 0 || indexStats.crawling) {
      status.textContent = 'Searching live servers…';
      liveSearch(trimmed, token, holder, status, []);
    } else {
      status.textContent = 'No matches.';
    }
  }

  // ---------- downloads & library ----------
  function downloadRow(job) {
    const running = ACTIVE.includes(job.status);
    return h('div', { class: `nf-dl ${job.status}`, id: `nf-dl-${job.id}` },
      h('div', { class: 'nf-dl-head' },
        h('strong', {}, job.title),
        h('span', { class: 'nf-muted' }, job.status),
        ['error', 'cancelled'].includes(job.status) && h('button', { type: 'button', class: 'nf-btn small', onclick: () => ipcRenderer.invoke('download-retry', job.id) }, 'Retry'),
        h('button', { type: 'button', class: 'nf-btn small', onclick: () => ipcRenderer.invoke('download-cancel', job.id) }, running ? 'Cancel' : 'Dismiss')),
      h('div', { class: `nf-bar ${running ? 'live' : ''}` }, h('i', { style: `width:${job.percent}%` })),
      h('div', { class: 'nf-muted' }, job.detail));
  }

  function showJobs(jobs) {
    const active = jobs.filter((j) => ACTIVE.includes(j.status)).length;
    const count = $('nf-dl-count');
    count.textContent = active || '';
    count.style.display = active ? 'inline-block' : 'none';
    const holder = $('nf-queue');
    if (holder) holder.replaceChildren(...(jobs.length ? jobs.map(downloadRow) : [h('p', { class: 'nf-muted' }, 'Nothing downloading.')]));
  }

  async function renderLibrary() {
    page = 'library';
    renderToken++;
    const root = $('content-library');
    const [items, jobs] = await Promise.all([ipcRenderer.invoke('library-list'), ipcRenderer.invoke('download-list')]);
    root.replaceChildren(
      h('h2', { class: 'nf-section' }, 'Downloads'), h('div', { id: 'nf-queue' }),
      h('h2', { class: 'nf-section' }, 'My Library'),
      items.length
        ? h('div', { class: 'nf-library' }, items.map((item) => h('div', { class: `nf-lib ${item.threat ? 'threat' : ''}` },
          h('strong', {}, item.title),
          h('span', { class: 'nf-muted' }, [item.kind, humanSize(item.sizeBytes), item.threat ? '⚠ Defender warning' : (item.scanned ? '✓ scanned' : '')].filter(Boolean).join(' • ')),
          h('div', { class: 'nf-actions' },
            item.launchPath && h('button', { type: 'button', class: 'nf-btn primary small', onclick: () => act('library-play', { id: item.id }) }, '▶ Play'),
            h('button', { type: 'button', class: 'nf-btn small', onclick: () => openManage(item.id) }, 'Install & manage'),
            h('button', { type: 'button', class: 'nf-btn small', onclick: () => ipcRenderer.invoke('library-open', item.id) }, 'Folder')))))
        : h('p', { class: 'nf-muted' }, 'Finished downloads appear here.'));
    showJobs(jobs);
  }

  async function act(channel, payload) {
    const res = await ipcRenderer.invoke(channel, payload);
    if (res.success) toast('Done', res.message || 'OK', 'success');
    else if (!res.canceled) toast('Could not do that', res.error || 'Unknown error', 'error');
    return res;
  }

  async function openManage(id) {
    const data = await ipcRenderer.invoke('library-files', id);
    if (!data.success) { toast('Library', data.error, 'error'); return; }
    const { item } = data;
    const fileRow = (file, buttons) => h('div', {}, h('span', { title: file.path }, file.name), h('span', { class: 'nf-actions' }, buttons));
    const button = (text, onclick, cls = '') => h('button', { type: 'button', class: `nf-btn small ${cls}`, onclick }, text);

    const install = async (file) => {
      let res = await ipcRenderer.invoke('library-install', { id, file: file.path });
      if (res.threat) {
        if (!confirm('Windows Defender flagged this download. Running it could harm your PC. Run it anyway?')) return;
        res = await ipcRenderer.invoke('library-install', { id, file: file.path, ignoreThreat: true });
      }
      toast(res.success ? 'Installer' : 'Could not install', res.message || res.error, res.success ? 'success' : 'error');
    };
    const remove = async (deleteFiles) => {
      if (deleteFiles && !confirm(`Move "${item.title}" and its files to the Recycle Bin?`)) return;
      const res = await act('library-remove', { id, deleteFiles });
      if (res.success) { closeOverlay(); renderLibrary(); }
    };
    const section = (title, list, buttons) => list.length > 0 && h('div', { class: 'nf-files' }, h('h3', {}, title), list.slice(0, 25).map((f) => fileRow(f, buttons(f))));

    openOverlay('', h('div', { class: 'nf-modal-body' },
      h('h2', {}, item.title),
      item.threat && h('p', { class: 'nf-warning' }, '⚠ Windows Defender flagged something here. Check Windows Security first.'),
      section('Installers', data.installers, (f) => button(/\.apk$/i.test(f.name) ? 'Install on phone' : 'Install', () => install(f), 'primary')),
      section('Programs', data.programs, (f) => [
        button('▶ Play', async () => { await act('library-play', { id, file: f.path }); renderLibrary(); }, 'primary'),
        button('Desktop shortcut', () => act('library-shortcut', { id, file: f.path }))
      ]),
      section('Videos', data.videos, (f) => button('▶ Play', () => act('library-play', { id, file: f.path }), 'primary')),
      !data.installers.length && !data.programs.length && !data.videos.length &&
        h('p', {}, data.archives ? 'Only archives here. Install 7-Zip, then download again with unpacking on.' : 'Nothing to run here. Open the folder to use the files.'),
      h('div', { class: 'nf-actions' },
        button('Link installed game…', async () => { const r = await act('library-link', id); if (r.success) renderLibrary(); }),
        button('Open folder', () => ipcRenderer.invoke('library-open', id)),
        button('Remove from library', () => remove(false)),
        button('Delete files', () => remove(true), 'danger'))));
  }

  // ---------- one-tap setup ----------
  async function runSetup() {
    const bar = h('i', { style: 'width:0%' });
    const status = h('p', {}, 'Starting…');
    const body = h('div', { class: 'nf-modal-body' }, h('h2', {}, '⚡ One-Tap Setup'), h('div', { class: 'nf-bar big', id: 'nf-setup-bar' }, bar), status);
    openOverlay('', body);
    ipcRenderer.removeAllListeners('setup-progress');
    ipcRenderer.on('setup-progress', (event, p) => {
      bar.style.width = `${Math.round((p.checked / p.total) * 100)}%`;
      status.textContent = `Checked ${p.checked} of ${p.total} • ${p.found} working • ${p.name}`;
    });
    const res = await ipcRenderer.invoke('one-tap-setup');
    if (!res.success) { status.textContent = `Setup failed: ${res.error}`; return; }
    sourceCache.clear();
    infoCache.clear();
    bar.style.width = '100%';
    status.textContent = res.ready
      ? `${res.ready} ${res.ready === 1 ? 'server works' : 'servers work'} on your connection. ${res.added.length} added, ${res.existing.length} were already set up.`
      : 'No server in the directory answered. Turn off any VPN, or paste your ISP\'s server address below.';
    body.append(
      h('div', { class: 'nf-actions' }, h('button', { type: 'button', class: 'nf-btn primary', onclick: () => { closeOverlay(); showTab('home'); } }, 'Start browsing')),
      addressBox());
  }

  // ---------- wiring ----------
  function showTab(name) {
    $(`tab-${name}`).click();
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.nav-tab').forEach((tab) => tab.addEventListener('click', () => {
      closeOverlay();
      $('nf-search').value = '';
      searchToken++;
      const name = tab.dataset.tab;
      if (PAGES.includes(name)) renderPage(name);
      else if (name === 'library') renderLibrary();
      else { page = name; renderToken++; }
    }));
    $('nf-setup-btn').addEventListener('click', runSetup);
    $('nf-search').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => search(e.target.value), 150);
    });
    $('nf-overlay').addEventListener('click', (e) => { if (e.target.id === 'nf-overlay') closeOverlay(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const picture = document.querySelector('.nf-lightbox');
        if (picture) picture.remove();
        else closeOverlay();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('nf-search').focus(); }
    });
    window.addEventListener('scroll', () => $('nf-nav').classList.toggle('solid', window.scrollY > 30), { passive: true });

    const online = $('nf-online-details');
    ipcRenderer.invoke('get-online-details').then((on) => { online.checked = on !== false; });
    online.addEventListener('change', async () => {
      await ipcRenderer.invoke('set-online-details', online.checked);
      metaMemo.clear();
      renderPage(PAGES.includes(page) ? page : 'home');
      if (!PAGES.includes(page)) showTab('home');
    });

    ipcRenderer.on('downloads-changed', (event, jobs) => showJobs(jobs));
    ipcRenderer.on('library-changed', () => { if (page === 'library' && $('content-library').classList.contains('active')) renderLibrary(); });
    ipcRenderer.on('config-changed', () => { sourceCache.clear(); if (PAGES.includes(page) && !$('nf-search').value) renderPage(page); });
    ipcRenderer.on('index-progress', (event, stats) => {
      const prevTitles = indexStats.totalTitles;
      indexStats = stats || indexStats;
      updateSearchInputHint();
      if (activeSearchMetaEl && activeSearchMetaEl.isConnected) fillIndexMeta(activeSearchMetaEl);
      if (lastSearchHadNoIndexHits && indexStats.totalTitles > prevTitles && $('content-search').classList.contains('active') && $('nf-search').value.trim().length >= 2) {
        search($('nf-search').value);
      }
    });
    ipcRenderer.invoke('index-status').then((stats) => {
      if (stats) {
        indexStats = stats;
        updateSearchInputHint();
      }
    });

    renderPage('home');
  });
})();
