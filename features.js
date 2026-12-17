// IPC for the streaming-style front end: discovery, shelves, downloads and library.
const fs = require('fs');
const path = require('path');
const { DownloadManager } = require('./installer');
const { createMetadata } = require('./metadata');
const { BDIX_FTP_CATALOG, smartProbe, oneTapSetup, mapLimit, categorize } = require('./bdix');
const { SearchIndex } = require('./searchIndex');
const { crawlSource } = require('./crawler');

const isWeb = (u) => /^https?:\/\//i.test(String(u || ''));
const STALE_INDEX_MS = 12 * 60 * 60 * 1000;
const BDIX_URLS = new Set(BDIX_FTP_CATALOG.map((s) => String(s.url || '').replace(/\/+$/, '')));

module.exports = function registerFeatures({ app, ipcMain, shell, dialog, PrefsFields, getRclone, getWindow, rclonePath, notify, onRemotesChanged }) {
  const send = (channel, data) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };

  let manager = null;
  const downloads = () => {
    if (!manager) {
      manager = new DownloadManager({
        store: getRclone().store,
        app,
        shell,
        rclonePath,
        notify: send,
        toast: notify,
        freeBytes: (dir) => {
          try {
            const s = fs.statfsSync(dir);
            return s.bavail * s.bsize;
          } catch (e) {
            return null;
          }
        }
      });
    }
    return manager;
  };

  // ---------- search index & background crawler ----------
  const isTestMode = process.argv.includes('--run-tests') || process.argv.includes('--capture-docs');
  const index = new SearchIndex(path.join(app.getPath('userData'), 'index.json'));
  index.load();

  let activeCrawl = null;
  let activeSignal = null;
  let pendingFollowUp = false;

  const getCrawlableRows = () => {
    const rclone = getRclone();
    if (!rclone) return [];
    const allRows = rclone.getHomeRows();
    if (rclone.getScanResults().length > 0) return allRows;
    const customUrls = new Set(rclone.getCustomFtpServers().map((s) => String(s.url || '').replace(/\/+$/, '')));
    return allRows.filter((r) => {
      const key = String(r.url || '').replace(/\/+$/, '');
      return r.source === 'My Saved Servers' || customUrls.has(key) || !BDIX_URLS.has(key);
    });
  };

  const broadcastIndexStatus = () => send('index-progress', index.stats());

  async function startCrawl({ force = false, manual = false } = {}) {
    if (isTestMode && !manual) return index.stats();

    if (activeCrawl) {
      if (force && activeSignal) {
        activeSignal.aborted = true;
        try { await activeCrawl; } catch (e) {}
      } else {
        pendingFollowUp = true;
        return index.stats();
      }
    }

    const rows = getCrawlableRows();
    const targets = force ? rows : rows.filter((r) => !index.isSourceFresh(r.url, STALE_INDEX_MS));
    if (!targets.length) {
      broadcastIndexStatus();
      return index.stats();
    }

    const signal = { aborted: false };
    activeSignal = signal;
    index.crawling = true;

    let doneSources = 0;
    const liveBySource = new Map();
    let lastEmit = 0;

    const updateProgress = (currentSource = '', forceEmit = false) => {
      let inFlight = 0;
      for (const count of liveBySource.values()) inFlight += count;
      index.progress = {
        doneSources,
        totalSources: targets.length,
        indexedTitles: index.records.length + inFlight,
        currentSource
      };
      const now = Date.now();
      if (forceEmit || now - lastEmit >= 250) {
        lastEmit = now;
        broadcastIndexStatus();
      }
    };

    updateProgress(targets[0].title || targets[0].source || '', true);

    activeCrawl = (async () => {
      try {
        await mapLimit(targets, 2, async (row) => {
          if (signal.aborted) return;
          const label = row.title || row.source || row.url;
          liveBySource.set(row.url, 0);
          updateProgress(label);

          const res = await crawlSource(getRclone(), row, {
            concurrency: 4,
            signal,
            onProgress: ({ titles }) => {
              if (signal.aborted) return;
              liveBySource.set(row.url, titles);
              updateProgress(label);
            }
          });

          liveBySource.delete(row.url);
          if (signal.aborted) return;

          doneSources++;
          if (res.success && (res.records.length > 0 || !index.sources[row.url])) {
            index.replaceSource(row.url, res.records, { title: label });
            index.save();
          }
          updateProgress(label, true);
        });
      } finally {
        index.crawling = false;
        index.progress = null;
        activeCrawl = null;
        activeSignal = null;
        broadcastIndexStatus();
        if (pendingFollowUp && !signal.aborted) {
          pendingFollowUp = false;
          startCrawl({ force: false });
        }
      }
    })();

    return index.stats();
  }

  ipcMain.handle('search-index', (event, { query, category, limit } = {}) => ({
    ...index.search(query || '', { limit: limit || 100, category }),
    stats: index.stats()
  }));
  ipcMain.handle('index-status', () => index.stats());
  ipcMain.handle('index-rebuild', () => startCrawl({ force: true, manual: true }));

  if (!isTestMode) {
    app.whenReady().then(() => {
      setTimeout(() => startCrawl({ force: false }), 1500);
    });
  }

  // ---------- discovery ----------
  let setupRunning = null;
  ipcMain.handle('one-tap-setup', () => {
    if (!setupRunning) {
      setupRunning = oneTapSetup(getRclone(), (p) => send('setup-progress', p))
        .then((r) => {
          onRemotesChanged();
          startCrawl({ force: false });
          return { success: true, total: r.total, online: r.online, ready: r.ready, added: r.added, existing: r.existing };
        })
        .catch((e) => ({ success: false, error: e.message }))
        .finally(() => { setupRunning = null; });
    }
    return setupRunning;
  });

  // ---------- title details ----------
  let metadata = null;
  const onlineDetails = () => getRclone().store.get('onlineDetails') !== false;
  ipcMain.handle('get-metadata', (event, query) => {
    if (!onlineDetails()) return { found: false, off: true };
    if (!metadata) metadata = createMetadata({ store: getRclone().store });
    return metadata.lookup(query || {});
  });
  ipcMain.handle('get-online-details', () => onlineDetails());
  ipcMain.handle('set-online-details', (event, on) => {
    getRclone().store.set('onlineDetails', !!on);
    return true;
  });

  ipcMain.handle('add-server', async (event, server) => {
    try {
      const res = await getRclone().addServerRemotes([server]);
      onRemotesChanged();
      startCrawl({ force: false });
      return { success: true, name: res.added[0] || res.existing[0] };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // One tap for any address the user has; accepts several at once, one per line
  ipcMain.handle('add-addresses', async (event, text) => {
    const list = String(text || '').split(/[\s,]+/).filter(Boolean).slice(0, 60);
    const rclone = getRclone();
    const results = await mapLimit(list, 6, (address) => smartProbe(rclone, address));
    const ready = results.filter((r) => r.online && r.mountable && !r.authRequired);
    try {
      const added = await rclone.addServerRemotes(ready);
      for (const r of ready) {
        if (isWeb(r.url)) rclone.addCustomFtpServer({ id: r.id, name: r.name, url: r.url });
      }
      // Remember their folders, so each one gets its own shelf (Movies, Games, ...)
      if (ready.length) {
        const scan = rclone.getScanResults();
        const known = new Set(ready.map((r) => r.url));
        rclone.saveScanResults([...ready, ...scan.filter((s) => !known.has(s.url))]);
      }
      onRemotesChanged();
      startCrawl({ force: false });
      return {
        success: true,
        added: added.added,
        existing: added.existing,
        failed: results.filter((r) => !ready.includes(r)).map((r) => ({
          url: r.url,
          reason: r.authRequired ? 'needs a username and password' : r.online ? 'opens a web page, not a file listing' : (r.error || 'no answer')
        }))
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ---------- browsing ----------
  ipcMain.handle('get-home-rows', () => {
    const rows = getRclone().getHomeRows();
    const scanned = getRclone().getScanResults().length > 0;
    if (!isTestMode && !index.crawling) {
      const crawlable = getCrawlableRows();
      if (crawlable.some((r) => !index.isSourceFresh(r.url, STALE_INDEX_MS))) {
        setTimeout(() => startCrawl({ force: false }), 500);
      }
    }
    return { rows, scanned };
  });

  ipcMain.handle('browse-catalog-source', async (event, { url, options }) => {
    if (!isWeb(url)) return { success: false, error: 'Unsupported address.' };
    const res = await getRclone().browseCatalogSource(url, options || {});
    if (res.success) res.items = res.items.map((i) => ({ ...i, category: categorize(i.name, i.url) }));
    return res;
  });

  ipcMain.handle('inspect-catalog-folder', async (event, url) => {
    if (!isWeb(url)) return { success: false, error: 'Unsupported address.' };
    return getRclone().inspectCatalogFolder(url);
  });

  ipcMain.handle('stream-direct-url', async (event, { url, skipSsl, next }) => {
    if (!isWeb(url)) return { success: false, error: 'Unsupported address.' };
    const res = getRclone().streamUrlInMediaPlayer(url, !!skipSsl, (next || []).filter(isWeb));
    if (!res.success && res.fallbackUrl) {
      await shell.openExternal(res.fallbackUrl);
      return { success: true, player: 'your browser' };
    }
    return res;
  });

  // My List and Continue Watching
  ipcMain.handle('get-user-lists', () => getRclone().store.get('userLists') || { myList: [], recent: [] });
  ipcMain.handle('set-user-lists', (event, lists) => {
    getRclone().store.set('userLists', {
      myList: (lists.myList || []).slice(0, 200),
      recent: (lists.recent || []).slice(0, 30)
    });
    return { success: true };
  });

  // ---------- downloads & library ----------
  ipcMain.handle('download-enqueue', (event, request) => {
    const destFolder = request.destFolder || getRclone().getSetting(PrefsFields.PREFKEY_DEFAULT_DOWNLOAD_PATH);
    return downloads().enqueue({ ...request, destFolder });
  });
  ipcMain.handle('download-list', () => downloads().list());
  ipcMain.handle('download-cancel', (event, id) => downloads().cancel(id));
  ipcMain.handle('download-retry', (event, id) => downloads().retry(id));

  ipcMain.handle('library-list', () => downloads().library());
  ipcMain.handle('library-files', (event, id) => downloads().files(id));
  ipcMain.handle('library-install', (event, { id, file, ignoreThreat }) => downloads().install(id, file, { ignoreThreat }));
  ipcMain.handle('library-play', (event, { id, file }) => (file ? downloads().play(id, file) : downloads().playLinked(id)));
  ipcMain.handle('library-shortcut', (event, { id, file }) => downloads().shortcut(id, file));
  ipcMain.handle('library-link', async (event, id) => {
    const res = await dialog.showOpenDialog(getWindow(), {
      title: 'Where is it installed? Pick the program',
      properties: ['openFile'],
      filters: [{ name: 'Programs', extensions: ['exe', 'lnk'] }]
    });
    return res.canceled ? { success: false, canceled: true } : downloads().link(id, res.filePaths[0]);
  });
  ipcMain.handle('library-open', (event, id) => {
    const item = downloads().item(id);
    if (!item) return { success: false };
    shell.openPath(item.dir);
    return { success: true };
  });
  ipcMain.handle('library-remove', (event, { id, deleteFiles }) => downloads().remove(id, { deleteFiles }));

  app.on('will-quit', () => {
    if (activeSignal) activeSignal.aborted = true;
    manager && manager.shutdown();
  });
};
