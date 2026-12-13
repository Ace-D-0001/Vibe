// IPC for the streaming-style front end: discovery, shelves, downloads and library.
const fs = require('fs');
const path = require('path');
const { DownloadManager } = require('./installer');
const { createMetadata } = require('./metadata');
const { smartProbe, oneTapSetup, mapLimit, categorize } = require('./bdix');

const isWeb = (u) => /^https?:\/\//i.test(String(u || ''));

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

  // ---------- discovery ----------
  let setupRunning = null;
  ipcMain.handle('one-tap-setup', () => {
    if (!setupRunning) {
      setupRunning = oneTapSetup(getRclone(), (p) => send('setup-progress', p))
        .then((r) => {
          onRemotesChanged();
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
  ipcMain.handle('get-home-rows', () => ({ rows: getRclone().getHomeRows(), scanned: getRclone().getScanResults().length > 0 }));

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

  app.on('will-quit', () => manager && manager.shutdown());
};
