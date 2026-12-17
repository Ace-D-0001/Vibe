// Breadth-first HTTP directory crawler that classifies grouping folders vs. title folders
// so it indexes every movie, series, game, and software title without opening title folders.
const { categorize } = require('./bdix');

const MAX_DEPTH = 6;
const DEFAULT_CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 6000;
const MAX_RETRIES = 2;

const VIDEO_EXT_RX = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv|flv|mpg|mpeg)$/i;
const GAME_OR_APP_EXT_RX = /\.(iso|nsp|xci|pkg|apk|msi|dmg|appimage|exe)$/i;
const ARCHIVE_EXT_RX = /\.(rar|zip|7z)$/i;
const MULTIPART_CONT_RX = /\.(?:part0*(?:[2-9]|\d{2,})\.rar|r\d{2}|z\d{2}|\d{3})$/i;
const JUNK_FILE_RX = /^(?:sample|trailer|rarbg|readme|unins\d+|dxwebsetup|vc_redist|vcredist|directx|autorun|thumbs)\b/i;

// Subfolders that exist *inside* a single show/movie/game folder — finding these means the parent IS the title
const SEASON_OR_PART_RX = /^(?:seasons?\s*\d+|s\d{1,2}(?:\s*[-–—]\s*s?\d{1,2})?|specials?|extras?|featurettes?|bonus|subs?|subtitles?|ost|soundtracks?|samples?|covers?|artworks?|cd\s*\d+|disc\s*\d+|disk\s*\d+|dvd\s*\d+|crack|cracks|fix|updates?|dlc|patches?|redist|_commonredist|directx|support)$/i;

// Pure year or year-range folder names: "2024", "(2019)", "2010-2020", "1999 & Before", "Before 2000"
const YEAR_DIR_RX = /^\(?\[?\s*(?:19\d{2}|20\d{2})(?:\s*(?:[-–—&/]|to)\s*(?:19\d{2}|20\d{2}|present|now|before|older))?\s*\]?\)?$/i;
const BEFORE_YEAR_RX = /^(?:before|older\s+than|pre[- ]?|upto|up\s+to)\s*\(?(?:19\d{2}|20\d{2})\)?$/i;
const PURE_YEAR_EXTRACT_RX = /^\(?\[?\s*(19\d{2}|20\d{2})\s*\]?\)?$/;

// Single letter/digit or letter/number range: "A", "#", "0-9", "A - F", "[A-M]", "TV Series ♥ A — L"
const SINGLE_CHAR_RX = /^[(\[]?[a-z0-9#][)\]]?$/i;
const CHAR_RANGE_RX = /^[(\[]?(?:[a-z0-9#]|0\d?)\s*(?:[-–—~]|to)\s*(?:[a-z0-9#]|9+)[)\]]?$/i;
const SYMBOL_RANGE_RX = /[\u2605\u2665\u2666]|(?:^|\s)[a-z0-9]\s+[—–-]\s+[a-z0-9](?:$|\s)/i;

// Release / quality markers that strongly indicate a concrete media/game/software release folder
const RELEASE_TAG_RX = /\b(2160p|1080p|720p|480p|BluRay|BRRip|BDRip|WEB-?DL|WEBRip|HDRip|DVDRip|CAMRip|HDCAM|HEVC|x264|x265|H\.?264|H\.?265|10bit|AAC|DDP?5\.?1|Atmos|YTS|YIFY|Tigole|QxR|Pahe|AMZN|NF|DSNP|HMAX|FitGirl|DODI|ElAmigos|KaOs|GOG|CODEX|SKIDROW|PLAZA|RUNE|TENOKE|RAZOR1911|EMPRESS|Repack|Portable|Multilingual|x64|x86|win64|win32|macOS)\b/i;
const VERSION_TAG_RX = /\bv?\d+\.\d+(?:\.\d+){0,2}\b/i;
const SERIES_SPAN_RX = /\((?:TV\s+(?:Mini\s+)?)?Series|\bS\d{1,2}(?:E\d{1,2}|-S?\d{1,2})?\b|\bComplete\s+Series\b/i;

// Words that appear in category, language, genre, quality, or server organization folders
const GROUPING_WORDS = new Set([
  'movie', 'movies', 'film', 'films', 'cinema',
  'tv', 'web', 'series', 'show', 'shows', 'drama', 'dramas', 'serial', 'serials',
  'anime', 'animes', 'cartoon', 'cartoons', 'animation', 'animated',
  'game', 'games', 'gaming', 'pc', 'console', 'android', 'ios', 'ps2', 'ps3', 'ps4', 'ps5', 'psp', 'xbox', 'nintendo', 'switch', 'rom', 'roms',
  'software', 'softwares', 'soft', 'app', 'apps', 'application', 'applications', 'utility', 'utilities',
  'tutorial', 'tutorials', 'training', 'course', 'courses', 'learning', 'ebook', 'ebooks', 'book', 'books',
  'documentary', 'documentaries', 'docu', 'wrestling', 'wwe', 'aew', 'ufc', 'sport', 'sports', 'award', 'awards',
  'english', 'hindi', 'bangla', 'bengali', 'south', 'indian', 'tamil', 'telugu', 'malayalam', 'kannada', 'marathi', 'punjabi',
  'korean', 'kdrama', 'japanese', 'chinese', 'mandarin', 'cantonese', 'thai', 'indonesian', 'turkish', 'spanish', 'french', 'german', 'italian', 'russian', 'arabic', 'persian', 'iranian', 'pakistani', 'foreign', 'international', 'language',
  'kolkata', 'bollywood', 'hollywood', 'tollywood', 'dhallywood', 'kollywood',
  'dubbed', 'dub', 'dual', 'multi', 'audio', 'subbed', 'subtitle', 'subtitles', 'eng', 'hin', 'bng', 'org', 'original',
  '4k', 'uhd', '2160p', '1080p', '720p', '480p', 'hd', 'fhd', 'qhd', 'sd', '3d', 'imax',
  'bluray', 'brrip', 'bdrip', 'webrip', 'webdl', 'web', 'hdrip', 'dvdrip', 'dvd', 'hevc', 'x264', 'x265', '10bit', 'hdr',
  'imdb', 'top', '250', '100', '500', 'oscar', 'winning', 'winners',
  'all', 'new', 'latest', 'recent', 'upcoming', 'old', 'older', 'classic', 'classics', 'evergreen', 'golden', 'popular', 'trending', 'featured', 'best', 'hit', 'hits',
  'other', 'others', 'misc', 'miscellaneous', 'extra', 'uncategorized',
  'collection', 'collections', 'boxset', 'franchise', 'universe', 'pack', 'packs',
  'action', 'adventure', 'comedy', 'crime', 'fantasy', 'horror', 'mystery', 'romance', 'romantic', 'sci', 'fi', 'scifi', 'science', 'fiction', 'thriller', 'suspense', 'war', 'western', 'family', 'kids', 'children', 'musical', 'music', 'biography', 'biopic', 'history', 'historical', 'superhero',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'ftp', 'data', 'ftpdata', 'server', 'drive', 'disk', 'hdd', 'vol', 'volume', 'part', 'folder', 'folders', 'index', 'media', 'files', 'archive', 'archives', 'upload', 'uploads', 'download', 'downloads', 'shared', 'home', 'main',
  'windows', 'mac', 'macos', 'linux', 'os', 'iso', 'repack', 'repacks', 'portable',
  'and', 'or', 'the', 'of', 'in', 'by', 'for', 'with', 'to', 'from', 'only', 'zone', 'hub', 'corner', 'world'
]);

const COLLECTION_CONTAINER_RX = /\b(?:collections?|franchise|anthology|box\s*set|complete\s+pack|movies?\s+list|all\s+movies?)\s*$/i;

function cleanDirName(rawName) {
  let s = String(rawName || '').replace(/\/+$/, '').trim();
  try { s = decodeURIComponent(s); } catch (e) {}
  return s.trim();
}

function nameWords(text) {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function isYearOrLetterFolder(rawName) {
  const name = cleanDirName(rawName);
  if (!name) return false;
  return (
    YEAR_DIR_RX.test(name) ||
    BEFORE_YEAR_RX.test(name) ||
    SINGLE_CHAR_RX.test(name) ||
    CHAR_RANGE_RX.test(name) ||
    SYMBOL_RANGE_RX.test(name)
  );
}

function isGroupingFolder(rawName) {
  const name = cleanDirName(rawName);
  if (!name) return true;
  if (isYearOrLetterFolder(name)) return true;
  if (SEASON_OR_PART_RX.test(name)) return false;

  // Multi-movie franchise/collection container without a single release tag (e.g. "Marvel Collection", "James Bond Collection")
  if (COLLECTION_CONTAINER_RX.test(name) && !RELEASE_TAG_RX.test(name)) return true;

  const words = nameWords(name);
  if (!words.length) return true;

  // If every word is a generic grouping/category/language/quality word or a 4-digit year (e.g. "English Movies (1080p)", "Hindi 2024")
  // Note: avoid treating a pure 4-digit title + release year like "1917 (2019)" as grouping — that has 2 years!
  let yearCount = 0;
  let allGrouping = true;
  for (const w of words) {
    if (/^(?:19\d{2}|20\d{2})$/.test(w)) {
      yearCount++;
    } else if (!GROUPING_WORDS.has(w)) {
      allGrouping = false;
      break;
    }
  }
  if (allGrouping) {
    // "1917 (2019) 1080p" has 2 years + release tag -> NOT a grouping folder!
    if (yearCount >= 2 && (RELEASE_TAG_RX.test(name) || /\((?:19\d{2}|20\d{2})\)/.test(name))) {
      return false;
    }
    return true;
  }

  return false;
}

function isTitleFolder(rawName, rclone) {
  const name = cleanDirName(rawName);
  if (!name || isGroupingFolder(name) || SEASON_OR_PART_RX.test(name)) return false;

  const parsed = rclone.parseMediaTitle(name);
  if (parsed.year || parsed.quality) return true;
  if (RELEASE_TAG_RX.test(name) || SERIES_SPAN_RX.test(name) || VERSION_TAG_RX.test(name)) return true;

  return false;
}

function isLooseTitleFile(rawName) {
  const name = cleanDirName(rawName);
  if (!name || MULTIPART_CONT_RX.test(name) || JUNK_FILE_RX.test(name)) return false;
  if (VIDEO_EXT_RX.test(name) || GAME_OR_APP_EXT_RX.test(name) || ARCHIVE_EXT_RX.test(name)) return true;
  return false;
}

// Inspect the entries inside an opened directory to decide whether the directory ITSELF is a single title folder
// (for example, a bare-named folder like "Breaking Bad/" containing "Season 1/" or "Elden Ring/" containing "setup.exe").
function directoryLooksLikeSingleTitle(entries) {
  if (!entries || !entries.length) return false;
  const dirs = entries.filter((e) => e.isDir);
  const files = entries.filter((e) => !e.isDir);

  const mediaOrAppFiles = files.filter((f) =>
    VIDEO_EXT_RX.test(f.name) ||
    GAME_OR_APP_EXT_RX.test(f.name) ||
    ARCHIVE_EXT_RX.test(f.name) ||
    /\.(?:bin|cue|mdf|mds|nrg|vob|ifo|bup|srt|ass|sub|nfo)$/i.test(f.name)
  );

  // If all (or majority of) subdirectories are Season/Disc/Crack/Subs folders, the parent folder is the title
  const seasonOrPartDirs = dirs.filter((d) => SEASON_OR_PART_RX.test(cleanDirName(d.name)));
  if (dirs.length > 0 && seasonOrPartDirs.length === dirs.length) return true;
  if (seasonOrPartDirs.length >= 1 && dirs.length <= seasonOrPartDirs.length + 1 && !dirs.some((d) => isGroupingFolder(d.name))) {
    return true;
  }

  // If there are no child directories and there are media/installer/archive/disc files, the parent folder is the title
  // ONLY when there are few video files or auxiliary files (.nfo/.srt/setup.exe/part01.rar) indicating a single release
  if (dirs.length === 0 && mediaOrAppFiles.length > 0) {
    const hasAux = files.some((f) => /\.(?:nfo|srt|ass|sub|sfv|md5|bin)$/i.test(f.name) || MULTIPART_CONT_RX.test(f.name) || /^setup\.exe$/i.test(cleanDirName(f.name)));
    if (hasAux) return true;
    const videoFiles = files.filter((f) => VIDEO_EXT_RX.test(f.name) && !JUNK_FILE_RX.test(cleanDirName(f.name)));
    // 1-2 video files in a dedicated folder = single movie; multi-video without distinct release years = episodes/parts of one title
    if (videoFiles.length >= 1 && videoFiles.length <= 2) return true;
    if (videoFiles.length > 2) {
      if (videoFiles.every((f) => /\b(?:s\d{1,2}e\d{1,3}|ep?\s*\d{1,3}|\d{1,2}x\d{2})\b/i.test(f.name))) return true;
      const years = new Set();
      let withYear = 0;
      for (const f of videoFiles) {
        const m = f.name.match(/(?:^|[\s._(\[-])(19\d{2}|20\d{2})(?:$|[\s._)\]-])/);
        if (m) { withYear++; years.add(m[1]); }
      }
      if (withYear < videoFiles.length * 0.5 || years.size <= 1) return true;
    }
    if (videoFiles.length === 0 && mediaOrAppFiles.length <= 5) return true;
  }

  return false;
}

function isWithinScope(candidateUrl, baseOrigin, basePathPrefix) {
  try {
    const u = new URL(candidateUrl);
    if (u.origin !== baseOrigin) return false;
    return u.pathname.startsWith(basePathPrefix);
  } catch (e) {
    return false;
  }
}

async function fetchWithRetry(rclone, url, timeoutMs = FETCH_TIMEOUT_MS, retries = MAX_RETRIES) {
  let last = { success: false, error: 'Failed' };
  for (let attempt = 0; attempt <= retries; attempt++) {
    last = await rclone.fetchHttpDirectory(url, timeoutMs);
    if (last.success) return last;
    // Do not retry permanent HTTP status failures like 403 / 404
    if (last.error && /^HTTP (?:401|403|404|410)\b/.test(last.error)) return last;
  }
  return last;
}

function buildRecord(entry, rclone, row, inheritedCategory, inheritedYear, skipSsl) {
  const parsed = rclone.parseMediaTitle(entry.name);
  const catFromEntry = categorize(entry.name, entry.url);
  const category = (inheritedCategory && inheritedCategory !== 'mixed')
    ? inheritedCategory
    : (catFromEntry !== 'mixed' ? catFromEntry : (row.category || 'mixed'));

  return {
    name: cleanDirName(entry.name) || entry.name,
    cleanTitle: parsed.cleanTitle || cleanDirName(entry.name) || entry.name,
    year: parsed.year || inheritedYear || '',
    quality: parsed.quality || '',
    category,
    url: entry.url,
    isDir: !!entry.isDir,
    sourceUrl: row.url,
    sourceName: row.source || row.title || '',
    skipSsl: !!(skipSsl || entry.skipSsl || row.skipSsl),
    sizeText: entry.sizeText || ''
  };
}

/**
 * Breadth-first crawl of a single catalog source row.
 * Stops at title folders so we only make ~1 HTTP request per grouping folder.
 */
async function crawlSource(rclone, row, options = {}) {
  const concurrency = options.concurrency || DEFAULT_CONCURRENCY;
  const maxDepth = options.maxDepth !== undefined ? options.maxDepth : MAX_DEPTH;
  const timeoutMs = options.timeoutMs || FETCH_TIMEOUT_MS;
  const retries = options.retries !== undefined ? options.retries : MAX_RETRIES;
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const signal = options.signal || null;

  const records = [];
  const recordedUrls = new Set();
  const visited = new Set();

  const normUrlKey = (u) => {
    try {
      const parsed = new URL(u);
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch (e) {
      return String(u || '').replace(/\/+$/, '');
    }
  };

  let baseOrigin = '';
  let basePathPrefix = '/';
  try {
    const u = new URL(row.url);
    baseOrigin = u.origin;
    basePathPrefix = u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`;
  } catch (e) {
    return { success: false, error: 'Invalid source URL', records: [], requests: 0 };
  }

  let requests = 0;
  let rootOk = false;

  const pushRecord = (rec) => {
    const key = normUrlKey(rec.url);
    if (recordedUrls.has(key)) return;
    recordedUrls.add(key);
    records.push(rec);
  };

  // BFS queue items: { url, depth, category, inheritedYear, candidateEntry }
  // candidateEntry is set when an ambiguous non-root folder was opened so we can record IT if its contents prove it's a single title.
  const queue = [{
    url: row.url,
    depth: 0,
    category: row.category || 'mixed',
    inheritedYear: '',
    candidateEntry: null
  }];
  visited.add(normUrlKey(row.url));

  let active = 0;
  let aborted = false;

  await new Promise((resolve) => {
    const pump = () => {
      if (signal && signal.aborted) aborted = true;
      if (aborted) {
        if (active === 0) resolve();
        return;
      }
      if (queue.length === 0 && active === 0) {
        resolve();
        return;
      }
      while (!aborted && active < concurrency && queue.length > 0) {
        const task = queue.shift();
        active++;
        processTask(task).finally(() => {
          active--;
          pump();
        });
      }
    };

    const processTask = async (task) => {
      if (signal && signal.aborted) { aborted = true; return; }
      requests++;
      const res = await fetchWithRetry(rclone, task.url, timeoutMs, retries);
      if (signal && signal.aborted) { aborted = true; return; }
      if (!res.success) return;

      // Update scope prefix if the root URL redirected (e.g. http -> https)
      if (task.depth === 0) {
        rootOk = true;
        if (res.url) {
          try {
            const ru = new URL(res.url);
            baseOrigin = ru.origin;
            basePathPrefix = ru.pathname.endsWith('/') ? ru.pathname : `${ru.pathname}/`;
            visited.add(normUrlKey(res.url));
          } catch (e) {}
        }
      }

      const entries = (res.entries || []).filter((e) => isWithinScope(e.url, baseOrigin, basePathPrefix));

      // Self-correction: if this was an ambiguous subfolder and its contents look like a single movie/series/game/app,
      // index THIS folder as the title and stop descending!
      if (task.candidateEntry && directoryLooksLikeSingleTitle(entries)) {
        pushRecord(buildRecord(task.candidateEntry, rclone, row, task.category, task.inheritedYear, res.skipSsl));
        if (onProgress) onProgress({ titles: records.length, requests, source: row.title || row.url });
        return;
      }

      const dirs = entries.filter((e) => e.isDir);
      const files = entries.filter((e) => !e.isDir);

      // Index loose video/game/software files at this level
      for (const file of files) {
        if (isLooseTitleFile(file.name)) {
          pushRecord(buildRecord(file, rclone, row, task.category, task.inheritedYear, res.skipSsl));
        }
      }

      if (!dirs.length) {
        if (onProgress) onProgress({ titles: records.length, requests, source: row.title || row.url });
        return;
      }

      // Classify child directories
      const classified = dirs.map((d) => {
        const grouping = isGroupingFolder(d.name);
        const title = !grouping && isTitleFolder(d.name, rclone);
        return { dir: d, grouping, title };
      });

      const nonGroupingCount = classified.filter((c) => !c.grouping).length;
      const explicitTitleCount = classified.filter((c) => c.title).length;
      // If a strong share of siblings are explicit titles, or we are directly inside a pure year folder (e.g. "(2015)/"),
      // bare non-grouping sibling directories (like "Inside Out/" or "Breaking Bad/") are titles too!
      const siblingsAreTitles = (
        Boolean(task.inheritedYear) ||
        (nonGroupingCount >= 2 && explicitTitleCount / nonGroupingCount >= 0.4)
      );

      for (const { dir, grouping, title } of classified) {
        if (SEASON_OR_PART_RX.test(cleanDirName(dir.name))) continue;

        const dirCat = (task.category && task.category !== 'mixed')
          ? task.category
          : categorize(dir.name, dir.url);

        if (title || (!grouping && siblingsAreTitles) || (!grouping && task.depth >= maxDepth)) {
          pushRecord(buildRecord(dir, rclone, row, dirCat, task.inheritedYear, res.skipSsl));
          continue;
        }

        // Otherwise it's a grouping folder or an ambiguous folder within depth budget -> enqueue for BFS
        if (task.depth < maxDepth) {
          const key = normUrlKey(dir.url);
          if (visited.has(key)) continue;
          visited.add(key);

          const yearMatch = cleanDirName(dir.name).match(PURE_YEAR_EXTRACT_RX);
          const nextYear = yearMatch ? yearMatch[1] : task.inheritedYear;

          queue.push({
            url: dir.url,
            depth: task.depth + 1,
            category: dirCat,
            inheritedYear: nextYear,
            candidateEntry: grouping ? null : dir
          });
        }
      }

      if (onProgress) onProgress({ titles: records.length, requests, source: row.title || row.url });
    };

    pump();
  });

  return {
    success: !aborted && rootOk,
    rootOk,
    aborted,
    records,
    requests
  };
}

module.exports = {
  crawlSource,
  isGroupingFolder,
  isTitleFolder,
  isYearOrLetterFolder,
  directoryLooksLikeSingleTitle
};
