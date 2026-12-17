// Persistent in-memory inverted search index with prefix binary search,
// compound-word matching, trigram + Damerau-Levenshtein typo fallback, and ranking.
const fs = require('fs');
const path = require('path');

const INDEX_VERSION = 1;
const YEAR_TOKEN_RX = /^(19\d{2}|20[0-3]\d)$/;

function normalize(text) {
  if (!text) return '';
  let s = String(text);
  try { s = decodeURIComponent(s); } catch (e) {}
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[._\-()[\]{}+/\\,:;'"!?★♥♦—–]+/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text) {
  const norm = normalize(text);
  return norm ? norm.split(' ') : [];
}

function trigrams(word) {
  const w = `^${word}$`;
  if (w.length < 3) return [w];
  const out = [];
  for (let i = 0; i <= w.length - 3; i++) {
    out.push(w.slice(i, i + 3));
  }
  return out;
}

// Optimal string alignment / Damerau-Levenshtein with early exit when > maxDist
function damerauLevenshtein(a, b, maxDist = 2) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb <= maxDist ? lb : maxDist + 1;
  if (lb === 0) return la <= maxDist ? la : maxDist + 1;

  let prevPrev = new Uint16Array(lb + 1);
  let prev = new Uint16Array(lb + 1);
  let curr = new Uint16Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let val = Math.min(
        prev[j] + 1,        // deletion
        curr[j - 1] + 1,    // insertion
        prev[j - 1] + cost  // substitution
      );
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === cb) {
        val = Math.min(val, prevPrev[j - 2] + 1); // transposition
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function maxTyposFor(word) {
  if (word.length <= 3) return 0;
  if (word.length <= 7) return 1;
  return 2;
}

// Intersect two sorted Uint32Arrays (or number arrays) into a sorted number[]
function intersectSorted(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  const la = a.length;
  const lb = b.length;
  while (i < la && j < lb) {
    const va = a[i];
    const vb = b[j];
    if (va === vb) {
      out.push(va);
      i++;
      j++;
    } else if (va < vb) {
      i++;
    } else {
      j++;
    }
  }
  return out;
}

// Merge multiple sorted arrays into a single deduplicated sorted Uint32Array
function unionSorted(arrays) {
  if (arrays.length === 0) return new Uint32Array(0);
  if (arrays.length === 1) return arrays[0];
  let total = 0;
  for (const arr of arrays) total += arr.length;
  const buf = new Uint32Array(total);
  let offset = 0;
  for (const arr of arrays) {
    buf.set(arr, offset);
    offset += arr.length;
  }
  buf.sort();
  if (buf.length <= 1) return buf;
  let write = 1;
  for (let read = 1; read < buf.length; read++) {
    if (buf[read] !== buf[write - 1]) {
      buf[write++] = buf[read];
    }
  }
  return buf.subarray(0, write);
}

class SearchIndex {
  constructor(filePath = null) {
    this.filePath = filePath;
    this.records = [];
    this.sources = {}; // sourceUrl -> { crawledAt, count, title }
    this.urlSet = new Set();
    this.tokenMap = new Map();     // token -> Uint32Array of record indices
    this.sortedVocab = [];         // sorted string[] of all indexed tokens
    this.vocabTrigrams = new Map(); // trigram -> number[] of indices into sortedVocab
    this._dirty = true;
    this.crawling = false;
    this.progress = null;
  }

  load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return false;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!raw || raw.version !== INDEX_VERSION || !Array.isArray(raw.records)) return false;
      this.records = [];
      this.sources = raw.sources && typeof raw.sources === 'object' ? raw.sources : {};
      this.urlSet.clear();
      for (const r of raw.records) {
        this._pushRecord(r);
      }
      this._dirty = true;
      this._ensureBuilt();
      return true;
    } catch (e) {
      return false;
    }
  }

  save() {
    if (!this.filePath) return false;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const serializable = this.records.map((r) => ({
        name: r.name,
        cleanTitle: r.cleanTitle,
        year: r.year,
        quality: r.quality,
        category: r.category,
        url: r.url,
        isDir: r.isDir,
        sourceUrl: r.sourceUrl,
        sourceName: r.sourceName,
        skipSsl: r.skipSsl,
        sizeText: r.sizeText
      }));
      const payload = JSON.stringify({
        version: INDEX_VERSION,
        updatedAt: Date.now(),
        sources: this.sources,
        records: serializable
      });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, payload, 'utf8');
      try {
        fs.renameSync(tmp, this.filePath);
      } catch (renameErr) {
        fs.writeFileSync(this.filePath, payload, 'utf8');
        try { fs.unlinkSync(tmp); } catch (e) {}
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  clear() {
    this.records = [];
    this.sources = {};
    this.urlSet.clear();
    this.tokenMap.clear();
    this.sortedVocab = [];
    this.vocabTrigrams.clear();
    this._dirty = false;
  }

  _pushRecord(rec) {
    if (!rec || !rec.url) return false;
    const key = String(rec.url).replace(/\/+$/, '');
    if (this.urlSet.has(key)) return false;
    this.urlSet.add(key);

    const cleanTitle = rec.cleanTitle || rec.title || rec.name || '';
    const normTitle = normalize(cleanTitle);
    const normFull = normalize(`${cleanTitle} ${rec.name || ''} ${rec.year || ''} ${rec.quality || ''}`);
    const id = this.records.length;

    this.records.push({
      id,
      name: rec.name || cleanTitle,
      cleanTitle,
      title: cleanTitle,
      year: String(rec.year || ''),
      quality: rec.quality || '',
      category: rec.category || 'mixed',
      url: rec.url,
      isDir: !!rec.isDir,
      sourceUrl: rec.sourceUrl || '',
      sourceName: rec.sourceName || '',
      skipSsl: !!rec.skipSsl,
      sizeText: rec.sizeText || '',
      norm: normTitle || normFull,
      normFull
    });
    this._dirty = true;
    return true;
  }

  add(records) {
    if (!Array.isArray(records)) return 0;
    let added = 0;
    for (const r of records) {
      if (this._pushRecord(r)) added++;
    }
    return added;
  }

  removeSource(sourceUrl) {
    const target = String(sourceUrl || '').replace(/\/+$/, '');
    if (!target) return;
    delete this.sources[sourceUrl];
    delete this.sources[target];
    const kept = this.records.filter((r) => String(r.sourceUrl || '').replace(/\/+$/, '') !== target);
    if (kept.length === this.records.length) return;
    this.records = [];
    this.urlSet.clear();
    for (const r of kept) this._pushRecord(r);
    this._dirty = true;
  }

  replaceSource(sourceUrl, records, meta = {}) {
    this.removeSource(sourceUrl);
    const added = this.add((records || []).map((r) => ({ ...r, sourceUrl })));
    this.sources[sourceUrl] = {
      crawledAt: meta.crawledAt || Date.now(),
      count: added,
      title: meta.title || ''
    };
    this._dirty = true;
    return added;
  }

  isSourceFresh(sourceUrl, maxAgeMs = 12 * 60 * 60 * 1000) {
    const info = this.sources[sourceUrl] || this.sources[String(sourceUrl || '').replace(/\/+$/, '')];
    if (!info || !info.crawledAt) return false;
    return (Date.now() - info.crawledAt) < maxAgeMs;
  }

  _ensureBuilt() {
    if (!this._dirty) return;
    const postings = new Map(); // token -> number[]

    for (let id = 0; id < this.records.length; id++) {
      const rec = this.records[id];
      const titleTokens = tokenize(rec.cleanTitle);
      const fullTokens = rec.normFull ? rec.normFull.split(' ') : titleTokens;
      const localSeen = new Set();

      const addTok = (tok) => {
        if (!tok || localSeen.has(tok)) return;
        localSeen.add(tok);
        let list = postings.get(tok);
        if (!list) {
          list = [];
          postings.set(tok, list);
        }
        list.push(id);
      };

      for (const tok of fullTokens) addTok(tok);
      // Index adjacent token bigrams (e.g. "spider" + "man" -> "spiderman") for compound queries
      for (let i = 0; i < titleTokens.length - 1; i++) {
        const a = titleTokens[i];
        const b = titleTokens[i + 1];
        if (a.length + b.length <= 24) addTok(a + b);
      }
    }

    this.tokenMap.clear();
    const vocab = [];
    for (const [tok, list] of postings.entries()) {
      vocab.push(tok);
      this.tokenMap.set(tok, Uint32Array.from(list));
    }
    vocab.sort();
    this.sortedVocab = vocab;

    this.vocabTrigrams.clear();
    for (let vi = 0; vi < vocab.length; vi++) {
      const word = vocab[vi];
      if (word.length < 3) continue;
      const seenTri = new Set();
      for (const tri of trigrams(word)) {
        if (seenTri.has(tri)) continue;
        seenTri.add(tri);
        let bucket = this.vocabTrigrams.get(tri);
        if (!bucket) {
          bucket = [];
          this.vocabTrigrams.set(tri, bucket);
        }
        bucket.push(vi);
      }
    }

    this._dirty = false;
  }

  // Binary search sortedVocab for all tokens starting with `prefix`
  _prefixPostings(prefix) {
    const vocab = this.sortedVocab;
    let lo = 0;
    let hi = vocab.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (vocab[mid] < prefix) lo = mid + 1;
      else hi = mid;
    }
    const upper = `${prefix}\uffff`;
    const matchedArrays = [];
    for (let i = lo; i < vocab.length && vocab[i] <= upper; i++) {
      matchedArrays.push(this.tokenMap.get(vocab[i]));
    }
    return unionSorted(matchedArrays);
  }

  // Trigram + Damerau-Levenshtein typo expansion over vocabulary
  _fuzzyPostings(word) {
    const maxDist = maxTyposFor(word);
    if (maxDist === 0) return { ids: new Uint32Array(0), minDistById: null };

    const qTris = trigrams(word);
    const minShared = Math.max(1, Math.floor(qTris.length * 0.35));
    const counts = new Map(); // vocabIndex -> shared trigram count

    for (const tri of qTris) {
      const bucket = this.vocabTrigrams.get(tri);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        const vi = bucket[i];
        counts.set(vi, (counts.get(vi) || 0) + 1);
      }
    }

    const byDist = [[], [], []]; // dist 0, 1, 2 posting arrays
    for (const [vi, shared] of counts.entries()) {
      if (shared < minShared) continue;
      const candidate = this.sortedVocab[vi];
      // Allow fuzzy match against either full word or same-length prefix of longer word
      let dist = damerauLevenshtein(word, candidate, maxDist);
      if (dist > maxDist && candidate.length > word.length + 1 && word.length >= 4) {
        dist = damerauLevenshtein(word, candidate.slice(0, word.length), 1);
      }
      if (dist <= maxDist) {
        byDist[dist].push(this.tokenMap.get(candidate));
      }
    }

    const allArrays = [...byDist[0], ...byDist[1], ...byDist[2]];
    if (!allArrays.length) return { ids: new Uint32Array(0), minDistById: null };

    const minDistById = new Map();
    for (let d = 2; d >= 0; d--) {
      for (const arr of byDist[d]) {
        for (let i = 0; i < arr.length; i++) minDistById.set(arr[i], d);
      }
    }
    return { ids: unionSorted(allArrays), minDistById };
  }

  search(query, options = {}) {
    this._ensureBuilt();
    const limit = options.limit || 100;
    const categoryFilter = options.category && options.category !== 'home' && options.category !== 'all'
      ? options.category
      : null;

    const rawTokens = tokenize(query);
    if (!rawTokens.length) return { items: [], total: 0 };

    // Extract 4-digit year filter when accompanied by other search words
    let yearFilter = null;
    const words = [];
    for (const tok of rawTokens) {
      if (!yearFilter && rawTokens.length > 1 && YEAR_TOKEN_RX.test(tok)) {
        yearFilter = tok;
      } else {
        words.push(tok);
      }
    }
    // If all tokens were years (e.g. "2020 2021"), search them as regular tokens
    if (!words.length && yearFilter) {
      words.push(yearFilter);
      yearFilter = null;
    }

    // Step 1: Prefix binary search + AND intersection
    const tokenLists = words.map((w) => this._prefixPostings(w));
    tokenLists.sort((a, b) => a.length - b.length);

    let matchedIds = [];
    let typoMap = null; // recordId -> total typos

    if (tokenLists.length > 0 && tokenLists[0].length > 0) {
      let cur = tokenLists[0];
      for (let i = 1; i < tokenLists.length && cur.length > 0; i++) {
        cur = intersectSorted(cur, tokenLists[i]);
      }
      matchedIds = Array.from(cur);
    }

    const applyFilters = (ids) => ids.filter((id) => {
      const rec = this.records[id];
      if (categoryFilter && rec.category !== categoryFilter && rec.category !== 'mixed') return false;
      if (yearFilter && rec.year !== yearFilter) return false;
      return true;
    });

    matchedIds = applyFilters(matchedIds);

    // Step 2: Typo fallback (trigram + Damerau-Levenshtein) when prefix AND found nothing
    if (matchedIds.length === 0) {
      const expanded = [];
      const distMaps = [];
      let possible = true;

      for (const w of words) {
        const pref = this._prefixPostings(w);
        const fuzzy = this._fuzzyPostings(w);
        const combined = pref.length && fuzzy.ids.length
          ? unionSorted([pref, fuzzy.ids])
          : (pref.length ? pref : fuzzy.ids);
        if (!combined.length) {
          possible = false;
          break;
        }
        expanded.push({ ids: combined, pref, minDistById: fuzzy.minDistById });
      }

      if (possible && expanded.length > 0) {
        expanded.sort((a, b) => a.ids.length - b.ids.length);
        let cur = expanded[0].ids;
        for (let i = 1; i < expanded.length && cur.length > 0; i++) {
          cur = intersectSorted(cur, expanded[i].ids);
        }
        const filtered = applyFilters(Array.from(cur));
        if (filtered.length > 0) {
          typoMap = new Map();
          for (const id of filtered) {
            let typos = 0;
            for (const exp of expanded) {
              // 0 typos if id was in prefix match; otherwise fuzzy edit distance
              const d = exp.minDistById && exp.minDistById.has(id) ? exp.minDistById.get(id) : 0;
              // Check if prefix matched directly
              let inPref = false;
              let lo = 0;
              let hi = exp.pref.length - 1;
              while (lo <= hi) {
                const mid = (lo + hi) >>> 1;
                if (exp.pref[mid] === id) { inPref = true; break; }
                if (exp.pref[mid] < id) lo = mid + 1;
                else hi = mid - 1;
              }
              if (!inPref) typos += (d || 1);
            }
            typoMap.set(id, typos);
          }
          matchedIds = filtered;
        }
      }
    }

    // Step 3: Compound-split fallback (e.g. query "spider man" against single-word title "Spiderman")
    if (matchedIds.length === 0 && words.length > 1) {
      const joined = words.join('');
      const compoundIds = applyFilters(Array.from(this._prefixPostings(joined)));
      if (compoundIds.length > 0) matchedIds = compoundIds;
    }

    if (!matchedIds.length) return { items: [], total: 0 };

    // Step 4: Rank results
    const qPhrase = words.join(' ');
    const qJoined = words.join('');
    const scored = new Array(matchedIds.length);

    for (let i = 0; i < matchedIds.length; i++) {
      const id = matchedIds[i];
      const rec = this.records[id];
      const norm = rec.norm;
      let score = 0;

      if (norm === qPhrase || norm.replace(/\s+/g, '') === qJoined) {
        score += 100;
      } else if (norm.startsWith(qPhrase) || norm.replace(/\s+/g, '').startsWith(qJoined)) {
        score += 60;
      }

      // Check if words appear in the same order in norm
      if (words.length > 1) {
        let pos = 0;
        let inOrder = true;
        for (const w of words) {
          const idx = norm.indexOf(w, pos);
          if (idx === -1) { inOrder = false; break; }
          pos = idx + w.length;
        }
        if (inOrder) score += 30;
      } else if (norm.split(' ').includes(words[0])) {
        // Exact whole-word match ranks higher than partial prefix match
        score += 25;
      }

      if (yearFilter && rec.year === yearFilter) score += 20;
      else if (rawTokens.length === 1 && YEAR_TOKEN_RX.test(rawTokens[0]) && rec.year === rawTokens[0]) score += 20;

      const typos = typoMap ? (typoMap.get(id) || 0) : 0;
      if (typos > 0) score -= typos * 15;

      // Shorter titles rank slightly higher as tie-breaker
      score -= Math.min(14, norm.length * 0.1);

      scored[i] = { rec, score };
    }

    scored.sort((a, b) => b.score - a.score || a.rec.cleanTitle.localeCompare(b.rec.cleanTitle));

    const total = scored.length;
    const top = scored.slice(0, limit).map(({ rec }) => ({
      name: rec.name,
      cleanTitle: rec.cleanTitle,
      title: rec.cleanTitle,
      year: rec.year,
      quality: rec.quality,
      category: rec.category,
      url: rec.url,
      isDir: rec.isDir,
      sourceName: rec.sourceName,
      skipSsl: rec.skipSsl,
      sizeText: rec.sizeText
    }));

    return { items: top, total };
  }

  stats() {
    const sourceUrls = Object.keys(this.sources);
    let lastUpdated = 0;
    for (const u of sourceUrls) {
      const t = this.sources[u] && this.sources[u].crawledAt;
      if (t && t > lastUpdated) lastUpdated = t;
    }
    return {
      totalTitles: this.records.length,
      totalSources: sourceUrls.length,
      lastUpdated: lastUpdated || null,
      crawling: this.crawling,
      progress: this.progress
    };
  }
}

module.exports = {
  SearchIndex,
  normalize,
  tokenize,
  trigrams,
  damerauLevenshtein
};
