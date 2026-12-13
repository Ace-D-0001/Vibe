// Story, rating, cast, screenshots and requirements for a title.
// Sources need no account or key: Cinemeta (movies, series), Steam (games), Wikipedia (software).
const https = require('https');

const CINEMETA = 'https://v3-cinemeta.strem.io';
const DAY = 24 * 60 * 60 * 1000;
const MAX_CACHE = 300;

function fetchJson(url, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'ANTI-desktop (media details)', Accept: 'application/json' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        resolve(fetchJson(new URL(res.headers.location, url).href, redirects - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 6 * 1024 * 1024) req.destroy(new Error('Reply too large'));
        else chunks.push(c);
      });
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
      });
      res.on('error', reject);
    });
    req.setTimeout(8000, () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
  });
}

const normalize = (text) => String(text || '')
  .toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
  .trim()
  .replace(/^(the|a|an) /, '')
  .replace(/ /g, '');

// Folder names carry release tags that no database knows about
function searchTitle(raw, category) {
  let t = String(raw || '').replace(/[._]+/g, ' ').replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/\((19|20)\d\d[^)]*\)/g, ' ');
  if (category === 'games' || category === 'software') {
    t = t
      .replace(/\b(fitgirl|dodi|elamigos|codex|skidrow|plaza|repack|portable|setup|installer|x64|x86|64 ?bit|32 ?bit|multi\d*|gog|steamrip)\b/gi, ' ')
      .replace(/\b(v|ver|version|build) ?\d+( \d+)*\b/gi, ' ')
      .replace(/\b\d+(\s\d+){2,}\b/g, ' ');
  } else {
    t = t.replace(/\b(season ?\d+|s\d\d?(e\d\d?)?|complete|1080p|720p|480p|2160p|4k|web ?dl|webrip|bluray|hdrip|dual audio|hindi|bangla|english|dubbed)\b.*$/i, ' ');
  }
  return t.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/[-–:|\s]+$/, '').trim();
}

// Wrong details are worse than none, so only accept the same title (and about the same year)
function pickMatch(list, title, year, getName, getYear) {
  const want = normalize(title);
  if (!want) return null;
  const same = (list || []).filter((c) => normalize(getName(c)) === want);
  if (!year) return same[0] || null;
  return same.find((c) => !getYear(c) || Math.abs(parseInt(getYear(c), 10) - parseInt(year, 10)) <= 1) || null;
}

const strings = (v, max) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').slice(0, max);
const httpsOnly = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : '');

async function fromCinemeta(get, title, year, type) {
  const search = await get(`${CINEMETA}/catalog/${type}/top/search=${encodeURIComponent(title)}.json`);
  const hit = pickMatch(search.metas, title, type === 'movie' ? year : '', (m) => m.name, (m) => m.releaseInfo);
  if (!hit || !/^tt\d+$/.test(hit.id)) return null;
  const { meta } = await get(`${CINEMETA}/meta/${type}/${hit.id}.json`);
  if (!meta) return null;

  const episodes = {};
  for (const v of (meta.videos || []).slice(0, 600)) {
    const num = v.episode !== undefined ? v.episode : v.number;
    if (v.season === undefined || num === undefined) continue;
    episodes[`${v.season}x${num}`] = {
      name: String(v.name || v.title || ''),
      overview: String(v.overview || v.description || '').slice(0, 300),
      thumbnail: httpsOnly(v.thumbnail)
    };
  }
  const trailer = (meta.trailers || []).find((t) => /^[\w-]{6,20}$/.test(t.source || ''));
  return {
    source: 'Cinemeta',
    title: meta.name,
    year: String(meta.releaseInfo || meta.year || ''),
    overview: String(meta.description || ''),
    rating: meta.imdbRating ? `${meta.imdbRating} IMDb` : '',
    runtime: String(meta.runtime || ''),
    genres: strings(meta.genres || meta.genre, 6),
    cast: strings(meta.cast, 10),
    director: strings(meta.director, 4),
    writer: strings(meta.writer, 4),
    country: String(meta.country || ''),
    awards: String(meta.awards || ''),
    poster: httpsOnly(meta.poster),
    backdrop: httpsOnly(meta.background),
    trailerUrl: trailer ? `https://www.youtube.com/watch?v=${trailer.source}` : '',
    episodes
  };
}

const htmlToLines = (html) => String(html || '')
  .replace(/<\s*(br|\/li|\/p|\/ul)\s*\/?>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&reg;/g, '®').replace(/&trade;/g, '™').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .split('\n').map((l) => l.trim()).filter((l) => l && !/^(minimum|recommended):?$/i.test(l)).slice(0, 14);

async function fromSteam(get, title, year) {
  const search = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(title)}&l=english&cc=us`);
  // Store search has no year, and remakes share names, so match on the name alone
  const hit = pickMatch(search.items, title, '', (i) => i.name, () => '');
  if (!hit || !Number.isInteger(hit.id)) return null;
  const reply = await get(`https://store.steampowered.com/api/appdetails?appids=${hit.id}&l=english`);
  const d = reply && reply[hit.id] && reply[hit.id].data;
  if (!d) return null;
  const req = d.pc_requirements || {};
  const released = (d.release_date && d.release_date.date) || '';
  return {
    source: 'Steam',
    title: d.name,
    year: (released.match(/(19|20)\d\d/) || [''])[0] || year || '',
    overview: htmlToLines(d.short_description).join(' '),
    rating: d.metacritic && d.metacritic.score ? `${d.metacritic.score} Metacritic` : '',
    genres: strings((d.genres || []).map((g) => g.description), 6),
    developers: strings(d.developers, 3),
    publishers: strings(d.publishers, 3),
    released,
    poster: `https://cdn.cloudflare.steamstatic.com/steam/apps/${hit.id}/library_600x900.jpg`,
    backdrop: httpsOnly(d.header_image),
    screenshots: (d.screenshots || []).slice(0, 8)
      .map((s) => ({ thumb: httpsOnly(s.path_thumbnail), full: httpsOnly(s.path_full) }))
      .filter((s) => s.thumb && s.full),
    minimum: htmlToLines(req.minimum),
    recommended: htmlToLines(req.recommended),
    pageUrl: `https://store.steampowered.com/app/${hit.id}/`
  };
}

async function fromWikipedia(get, title, hint) {
  const name = title.replace(/\s+\d+(\.\d+)*$/, '');
  const url = 'https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search&gsrlimit=5'
    + `&gsrsearch=${encodeURIComponent(`${name} ${hint}`)}&prop=extracts|pageimages&exintro=1&explaintext=1&exlimit=5&piprop=thumbnail&pithumbsize=600`;
  const reply = await get(url);
  const pages = Object.values((reply.query && reply.query.pages) || {}).sort((a, b) => a.index - b.index);
  const hit = pickMatch(pages, name, '', (p) => String(p.title).replace(/\s*\([^)]*\)$/, ''), () => '');
  if (!hit || !hit.extract) return null;
  return {
    source: 'Wikipedia',
    title: hit.title,
    overview: hit.extract.split('\n').filter(Boolean).slice(0, 2).join('\n\n').slice(0, 900),
    backdrop: httpsOnly(hit.thumbnail && hit.thumbnail.source),
    pageUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`
  };
}

function createMetadata({ store, get = fetchJson }) {
  const pending = new Map();

  async function find(title, year, category) {
    if (category === 'games') return (await fromSteam(get, title, year)) || fromWikipedia(get, title, 'video game');
    if (category === 'software') return fromWikipedia(get, title, 'software');
    const order = category === 'series' ? ['series', 'movie'] : ['movie', 'series'];
    return (await fromCinemeta(get, title, year, order[0])) || fromCinemeta(get, title, year, order[1]);
  }

  async function lookup({ title, year, category }) {
    const clean = searchTitle(title, category);
    if (!clean) return { found: false };
    const key = `${category}|${normalize(clean)}|${year || ''}`;
    const cache = store.get('metaCache') || {};
    const saved = cache[key];
    if (saved && Date.now() - saved.at < (saved.data.found ? 30 * DAY : DAY)) return saved.data;
    if (!pending.has(key)) {
      pending.set(key, find(clean, year, category)
        .then((info) => {
          const data = info ? { found: true, ...info } : { found: false };
          const all = store.get('metaCache') || {};
          all[key] = { at: Date.now(), data };
          const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
          for (const old of keys.slice(MAX_CACHE)) delete all[old];
          store.set('metaCache', all);
          return data;
        })
        // No internet or a busy service: say nothing found now, and try again later
        .catch(() => ({ found: false, offline: true }))
        .finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  return { lookup };
}

module.exports = { createMetadata, searchTitle, pickMatch };
