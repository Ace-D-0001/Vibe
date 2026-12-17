const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const { SearchIndex, damerauLevenshtein } = require('../searchIndex');
const { crawlSource, isGroupingFolder, isTitleFolder } = require('../crawler');

// Standalone media title parser & HTTP directory fetcher matching RcloneHelper.prototype
function createTestRcloneHelper() {
  return {
    parseMediaTitle(rawName) {
      let text = String(rawName || '').replace(/\/$/, '').trim();
      try { text = decodeURIComponent(text); } catch (e) {}
      text = text.replace(/\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv|flv|rar|zip|7z|iso|exe|apk)$/i, '');

      const yearMatch = text.match(/(?:^|[\s._(\[-\u2013\u2014])(19\d{2}|20\d{2})(?:$|[\s._)\]-\u2013\u2014])/);
      const year = yearMatch ? yearMatch[1] : '';

      const qualTokens = [];
      const qualPatterns = [
        /\b(2160p|4K|UHD)\b/i,
        /\b(1080p|720p|480p)\b/i,
        /\b(BluRay|BRRip|WEB-DL|WEBRip|HDRip|DVDRip|HEVC|x265|x264)\b/i,
        /\b(3D|IMAX|Dual[\s._-]?Audio|Hindi[\s._-]?Dubbed|Repack|FitGirl|DODI|GOG|PC)\b/i
      ];
      for (const rx of qualPatterns) {
        const m = text.match(rx);
        if (m && !qualTokens.includes(m[1])) qualTokens.push(m[1]);
      }

      let clean = text.replace(/[._]+/g, ' ');
      if (yearMatch) {
        const idx = clean.indexOf(yearMatch[1]);
        if (idx > 2) clean = clean.slice(0, idx);
      }
      clean = clean
        .replace(/\s*\(TV(?:\s+Mini)?\s+Series.*$/i, '')
        .replace(/\b(2160p|1080p|720p|480p|BluRay|BRRip|WEB-DL|WEBRip|HDRip|x264|x265|HEVC|10bit|AAC|DDP5|Pahe|YTS|YIFY|AMZN|NF)\b.*/i, '')
        .replace(/[([-\s\u2013\u2014]+$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

      return {
        cleanTitle: clean || text,
        year,
        quality: qualTokens.slice(0, 2).join(' ')
      };
    },

    fetchHttpDirectory(targetUrl, timeoutMs = 4000) {
      return new Promise((resolve) => {
        const parsed = new URL(targetUrl);
        const req = http.get(parsed, { timeout: timeoutMs }, (res) => {
          if (res.statusCode >= 400) {
            res.resume();
            return resolve({ success: false, error: `HTTP ${res.statusCode}` });
          }
          let html = '';
          res.on('data', (c) => { html += c.toString('utf8'); });
          res.on('end', () => {
            const entries = [];
            const linkRx = /<a\s+href="([^"]+)">([^<]+)<\/a>/gi;
            let m;
            while ((m = linkRx.exec(html)) !== null) {
              const href = m[1];
              const label = m[2].replace(/\/$/, '').trim();
              if (href === '../') continue;
              const resolved = new URL(href, targetUrl).href;
              entries.push({
                name: label,
                url: resolved,
                isDir: href.endsWith('/'),
                sizeText: '',
                skipSsl: false
              });
            }
            resolve({ success: true, url: targetUrl, skipSsl: false, entries });
          });
        });
        req.on('error', (e) => resolve({ success: false, error: e.message }));
        req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'Timed out' }); });
      });
    }
  };
}

function testSearchMatchingAndRanking() {
  console.log('1. Testing matching, compound words, typos, year filter, and ranking...');
  const helper = createTestRcloneHelper();
  const idx = new SearchIndex();

  const rawNames = [
    ['Spider.Man.No.Way.Home.2021.1080p.BluRay', 'movies'],
    ['Spider.Man.2002.1080p.BluRay', 'movies'],
    ['The.Amazing.Spider.Man.2012.720p', 'movies'],
    ['Interstellar (2014) 2160p 4K', 'movies'],
    ['Avengers.2019.Endgame.1080p.WEB-DL', 'movies'],
    ['Inception (2010) 1080p', 'movies'],
    ['Inception: Behind the Scenes (2010)', 'series'],
    ['The Inception of Cinema (2018)', 'movies'],
    ['Grand Theft Auto V - FitGirl Repack', 'games']
  ];

  idx.add(rawNames.map(([name, category], i) => ({
    name,
    ...helper.parseMediaTitle(name),
    category,
    url: `http://127.0.0.1/media/${i}/`,
    isDir: true,
    sourceName: 'TestServer'
  })));

  // Required queries for Spider.Man.No.Way.Home.2021.1080p
  for (const q of ['spider man', 'spiderman', 'no way home 2021', 'spidr man', 'spi']) {
    const res = idx.search(q);
    assert(
      res.items.some((it) => it.name.startsWith('Spider.Man.No.Way.Home.2021')),
      `Expected "${q}" to find Spider.Man.No.Way.Home.2021.1080p, got: ${res.items.map((x) => x.name).join(', ')}`
    );
  }

  // Out-of-order words: "avengers endgame" -> "Avengers.2019.Endgame"
  const avengers = idx.search('avengers endgame');
  assert.strictEqual(avengers.total, 1);
  assert(avengers.items[0].name.startsWith('Avengers.2019.Endgame'));

  // Typo: "intersteller" -> "Interstellar (2014)"
  const inter = idx.search('intersteller');
  assert.strictEqual(inter.total, 1);
  assert(inter.items[0].cleanTitle === 'Interstellar');

  // Year filter strictly excludes other years
  const spider2021 = idx.search('spider man 2021');
  assert.strictEqual(spider2021.total, 1, 'Expected only 2021 Spider-Man');
  assert.strictEqual(spider2021.items[0].year, '2021');

  // Category filter
  const gamesOnly = idx.search('grand theft', { category: 'games' });
  assert.strictEqual(gamesOnly.total, 1);
  const wrongCat = idx.search('grand theft', { category: 'movies' });
  assert.strictEqual(wrongCat.total, 0);

  // Ranking: exact title ("Inception") comes before partial matches
  const inc = idx.search('inception');
  assert(inc.items.length >= 3);
  assert.strictEqual(inc.items[0].cleanTitle, 'Inception', `Expected exact title first, got ${inc.items[0].cleanTitle}`);

  // Persistence round-trip
  const tmpFile = path.join(os.tmpdir(), `anti-search-test-${Date.now()}.json`);
  try {
    const persisted = new SearchIndex(tmpFile);
    persisted.replaceSource('http://127.0.0.1/media/', idx.records, { title: 'Media' });
    assert(persisted.save(), 'Expected save() to succeed');

    const reloaded = new SearchIndex(tmpFile);
    assert(reloaded.load(), 'Expected load() to succeed');
    assert.strictEqual(reloaded.records.length, rawNames.length);
    assert(reloaded.isSourceFresh('http://127.0.0.1/media/'));
    assert.strictEqual(reloaded.search('intersteller').total, 1);
  } finally {
    try { fs.unlinkSync(tmpFile); } catch (e) {}
  }

  assert.strictEqual(damerauLevenshtein('spidr', 'spider', 2), 1);
  assert.strictEqual(damerauLevenshtein('teh', 'the', 2), 1);
  console.log('   OK');
}

function test100kPerformance() {
  console.log('2. Benchmarking 100,000 indexed records...');
  const idx = new SearchIndex();
  const adj = ['Dark', 'Silent', 'Crimson', 'Lost', 'Golden', 'Quantum', 'Iron', 'Midnight', 'Eternal', 'Shadow', 'Frozen', 'Broken', 'Hidden', 'Last', 'Secret', 'Cyber'];
  const noun = ['Knight', 'Horizon', 'Empire', 'Protocol', 'Odyssey', 'Kingdom', 'Voyage', 'Fortress', 'Legacy', 'Chronicle', 'nebula', 'Signal', 'Frontier', 'Warrior', 'Labyrinth', 'paradox'];
  const extra = ['Rising', 'Returns', 'Unleashed', 'Origins', 'Reborn', 'Reloaded', 'Redemption', 'Awakening', 'Requiem', 'directive'];
  const cats = ['movies', 'series', 'games', 'software'];

  const bulk = new Array(100000);
  for (let i = 0; i < 100000; i++) {
    const a = adj[i % adj.length];
    const b = noun[(i >>> 4) % noun.length];
    const c = extra[(i >>> 8) % extra.length];
    const year = String(1980 + (i % 47));
    const title = `${a} ${b} ${c} ${i}`;
    bulk[i] = {
      name: `${a}.${b}.${c}.${i}.${year}.1080p`,
      cleanTitle: title,
      year,
      quality: '1080p',
      category: cats[i % 4],
      url: `http://10.0.0.1/item/${i}/`,
      isDir: true,
      sourceName: 'BenchServer'
    };
  }
  bulk[54321] = {
    name: 'Spider.Man.No.Way.Home.2021.1080p',
    cleanTitle: 'Spider Man No Way Home',
    year: '2021',
    quality: '1080p',
    category: 'movies',
    url: 'http://10.0.0.1/special/spiderman/',
    isDir: true,
    sourceName: 'BenchServer'
  };

  idx.add(bulk);
  // Warm build once (simulates index loaded at app startup)
  idx.search('warmup');

  const queries = [
    'spider man',
    'spiderman',
    'no way home 2021',
    'spidr man',
    'crimson odyssey 2015',
    'quantum protocol',
    'dark knight rising',
    'golden kingdom 1999',
    'eternal legacy',
    'shadow warrior',
    'cyber front',
    'midniht signal'
  ];

  const start = process.hrtime.bigint();
  for (const q of queries) {
    const res = idx.search(q, { limit: 100 });
    assert(res.total > 0, `Benchmark query "${q}" returned 0 results`);
  }
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  const avgMs = elapsedMs / queries.length;
  console.log(`   100k search: ${queries.length} queries in ${elapsedMs.toFixed(2)} ms (avg ${avgMs.toFixed(2)} ms/query)`);
  assert(avgMs < 20, `Expected avg query time < 20 ms on 100k records, got ${avgMs.toFixed(2)} ms`);
}

async function testCrawlerAgainstHttpTree() {
  console.log('3. Testing BFS crawler against local HTTP server tree...');
  const helper = createTestRcloneHelper();

  // Verify folder classification helpers directly
  assert(isGroupingFolder('(2015)'), '(2015) should be grouping');
  assert(isGroupingFolder('English Movies (1080p)'), 'English Movies (1080p) should be grouping');
  assert(isGroupingFolder('TV Series ♥  A  —  L'), 'Letter range should be grouping');
  assert(!isGroupingFolder('Mad.Max.Fury.Road.2015.1080p'), 'Movie folder must not be grouping');
  assert(isTitleFolder('Mad.Max.Fury.Road.2015.1080p', helper), 'Movie folder should be title');
  assert(isTitleFolder('1917 (2019) 1080p BluRay', helper), '1917 (2019) should be title');

  // Build a fake BDIX directory hierarchy with:
  // - 4 year folders (including 2015 and 1999, which old browseCatalogSource skipped!)
  // - 10 letter-range folders (old browseCatalogSource capped at 8!)
  // - Bare-named TV show folder ("Breaking Bad/") containing "Season 1/" & "Season 2/"
  // - Loose video file + sample junk file
  // - Deep chain beyond maxDepth=3 to test depth limit
  const tree = {
    '/catalog/': [
      { href: 'Movies/', label: 'Movies/' },
      { href: 'Series/', label: 'Series/' },
      { href: 'Deep/', label: 'Deep/' },
      { href: 'http://example.com/outside/', label: 'External Link/' }
    ],
    '/catalog/Movies/': [
      { href: '(2026)/', label: '(2026)/' },
      { href: '(2025)/', label: '(2025)/' },
      { href: '(2015)/', label: '(2015)/' },
      { href: '(1999)/', label: '(1999)/' }
    ],
    '/catalog/Movies/(2026)/': [
      { href: 'Project.Hail.Mary.2026.1080p/', label: 'Project.Hail.Mary.2026.1080p/' }
    ],
    '/catalog/Movies/(2025)/': [
      { href: 'Mickey.17.2025.1080p/', label: 'Mickey.17.2025.1080p/' }
    ],
    '/catalog/Movies/(2015)/': [
      { href: 'Mad.Max.Fury.Road.2015.1080p/', label: 'Mad.Max.Fury.Road.2015.1080p/' },
      { href: 'Inside Out/', label: 'Inside Out/' },
      { href: 'The.Martian.2015.1080p.mkv', label: 'The.Martian.2015.1080p.mkv' },
      { href: 'sample.mkv', label: 'sample.mkv' }
    ],
    '/catalog/Movies/(1999)/': [
      { href: 'The.Matrix.1999.1080p.BluRay/', label: 'The.Matrix.1999.1080p.BluRay/' }
    ],
    // If the crawler erroneously opened title folders, these traps would be hit!
    '/catalog/Movies/(2015)/Mad.Max.Fury.Road.2015.1080p/': [
      { href: 'Mad.Max.mkv', label: 'Mad.Max.mkv' }
    ],
    '/catalog/Movies/(1999)/The.Matrix.1999.1080p.BluRay/': [
      { href: 'The.Matrix.mkv', label: 'The.Matrix.mkv' }
    ],
    '/catalog/Series/': Array.from({ length: 10 }, (_, i) => {
      const ch = String.fromCharCode(65 + i * 2);
      const ch2 = String.fromCharCode(66 + i * 2);
      return { href: `Range-${i}/`, label: `TV Series ♥  ${ch}  —  ${ch2}/` };
    }),
    '/catalog/Series/Range-0/': [
      { href: 'Breaking%20Bad/', label: 'Breaking Bad/' }
    ],
    '/catalog/Series/Range-9/': [
      { href: 'Severance%20(TV%20Series%202022)/', label: 'Severance (TV Series 2022)/' }
    ],
    '/catalog/Series/Range-0/Breaking%20Bad/': [
      { href: 'Season%201/', label: 'Season 1/' },
      { href: 'Season%202/', label: 'Season 2/' }
    ],
    '/catalog/Series/Range-0/Breaking%20Bad/Season%201/': [
      { href: 'S01E01.mkv', label: 'S01E01.mkv' }
    ],
    '/catalog/Deep/': [{ href: 'Other/', label: 'Other/' }],
    '/catalog/Deep/Other/': [{ href: 'Misc/', label: 'Misc/' }],
    '/catalog/Deep/Other/Misc/': [{ href: 'Archive/', label: 'Archive/' }],
    '/catalog/Deep/Other/Misc/Archive/': [{ href: 'TooDeep.2020.1080p/', label: 'TooDeep.2020.1080p/' }]
  };
  for (let i = 1; i < 9; i++) {
    tree[`/catalog/Series/Range-${i}/`] = [
      { href: `Show.${i}.2021.1080p/`, label: `Show.${i}.2021.1080p/` }
    ];
  }

  const requestedPaths = new Set();
  const server = http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    requestedPaths.add(pathname);
    const list = tree[pathname];
    if (!list) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const links = ['<a href="../">../</a>', ...list.map((e) => `<a href="${e.href}">${e.label}</a>`)].join('\n');
    res.end(`<html><body>${links}</body></html>`);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const row = {
      url: `http://127.0.0.1:${port}/catalog/`,
      title: 'Test Catalog',
      source: 'Local BDIX',
      category: 'mixed'
    };

    const res = await crawlSource(helper, row, { maxDepth: 3, concurrency: 4 });
    assert(res.success, 'Crawl should succeed');

    const idx = new SearchIndex();
    idx.replaceSource(row.url, res.records, { title: row.title });

    // Older year movies (2015 and 1999) MUST be indexed
    assert.strictEqual(idx.search('mad max fury road').total, 1, '2015 movie should be indexed');
    assert.strictEqual(idx.search('the matrix 1999').total, 1, '1999 movie should be indexed');
    assert.strictEqual(idx.search('inside out 2015').total, 1, 'Bare movie inside (2015) should inherit year 2015');
    assert.strictEqual(idx.search('the martian').total, 1, 'Loose video file should be indexed');
    assert.strictEqual(idx.search('sample').total, 0, 'sample.mkv junk file must not be indexed');

    // 10th letter range (beyond old slice(0, 8)) MUST be indexed
    assert.strictEqual(idx.search('severance').total, 1, '10th letter range show should be indexed');

    // Bare-named show with Season 1/Season 2 subfolders MUST be indexed by show name without crawling Season 1
    assert.strictEqual(idx.search('breaking bad').total, 1, 'Bare-named show should be indexed');
    assert(!requestedPaths.has('/catalog/Series/Range-0/Breaking%20Bad/Season%201/'), 'Crawler must not descend into Season 1/');

    // Title folders MUST NOT be opened over HTTP
    assert(!requestedPaths.has('/catalog/Movies/(2015)/Mad.Max.Fury.Road.2015.1080p/'), 'Crawler must not open explicit movie title folders');
    assert(!requestedPaths.has('/catalog/Movies/(1999)/The.Matrix.1999.1080p.BluRay/'), 'Crawler must not open explicit movie title folders');

    // Depth limit (maxDepth: 3) MUST stop before depth 4 (/catalog/Deep/Other/Misc/Archive/)
    assert(!requestedPaths.has('/catalog/Deep/Other/Misc/Archive/'), 'Crawler must stop at maxDepth');
    assert.strictEqual(idx.search('toodeep').total, 0, 'Items beyond maxDepth must not be visited');

    console.log(`   OK (${res.records.length} titles indexed in ${res.requests} HTTP requests)`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

(async () => {
  try {
    testSearchMatchingAndRanking();
    test100kPerformance();
    await testCrawlerAgainstHttpTree();
    console.log('\nALL SEARCH INDEX & CRAWLER TESTS PASSED!');
  } catch (err) {
    console.error('\nTEST FAILED:', err);
    process.exit(1);
  }
})();
