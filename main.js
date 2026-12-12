const { app, Tray, Menu, MenuItem, dialog, ipcMain, BrowserWindow, Notification, shell, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { RcloneHelper, PrefsFields, ProfileStatus, BDIX_FTP_CATALOG } = require('./rcloneHelper');

// Keep the previous VIBE settings when upgrading to ANTI.
const antiUserDataPath = path.join(app.getPath('appData'), 'ANTI');
const antiStoreFile = path.join(antiUserDataPath, 'config.json');
if (!fs.existsSync(antiStoreFile)) {
  const legacyStoreFiles = [
    path.join(app.getPath('userData'), 'config.json'),
    path.join(app.getPath('appData'), 'VIBE', 'config.json'),
    path.join(app.getPath('appData'), 'rclone-manager-desktop', 'config.json')
  ];
  const legacyStore = legacyStoreFiles.find(file => file !== antiStoreFile && fs.existsSync(file));
  if (legacyStore) {
    try {
      fs.mkdirSync(antiUserDataPath, { recursive: true });
      fs.copyFileSync(legacyStore, antiStoreFile);
    } catch (e) {
      console.error('Could not migrate previous app settings:', e.message);
    }
  }
}
app.setPath('userData', antiUserDataPath);
app.setName('ANTI');
app.setAppUserModelId('com.anti.desktop');

let tray = null;
let settingsWindow = null;
let rclone = null;

// Prevent multiple instances (skipped in automated test / doc-capture mode)
if (!process.argv.includes('--run-tests') && !process.argv.includes('--capture-docs')) {
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
    return;
  }
}

app.on('second-instance', () => {
  if (settingsWindow) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.focus();
  } else {
    openSettingsWindow();
  }
});

// Hide from taskbar by default (runs purely in system tray)
app.dock && app.dock.hide(); 

// Auto-start check on startup
function checkAutoStart() {
  const runAtStartup = rclone.getSetting(PrefsFields.PREFKEY_RUN_AT_STARTUP);
  app.setLoginItemSettings({
    openAtLogin: runAtStartup,
    path: app.getPath('exe'),
    args: ['--hidden']
  });
}

// Check WinFsp and notify if missing
function checkWinFsp() {
  if (!rclone.isWinFspInstalled()) {
    showNotification(
      'Dependency Missing',
      'WinFsp is required to mount cloud drives. Click this notification to install it.',
      () => {
        rclone.installWinFsp();
      }
    );
  }
}

// Restore saved profiles state + per-remote Auto-Mount on boot
async function restoreProfilesState(delayMs = 5000) {
  const registryStr = rclone.getSetting(PrefsFields.HIDDENKEY_PROFILE_REGISTRY) || '{}';
  let registry = {};
  try {
    registry = JSON.parse(registryStr);
  } catch (e) {
    console.error('Failed to parse profile registry:', e);
  }

  const optionsStr = rclone.getSetting(PrefsFields.HIDDENKEY_PROFILE_OPTIONS) || '{}';
  let profileOptions = {};
  try {
    profileOptions = JSON.parse(optionsStr);
  } catch (e) {}

  const profiles = await rclone.listRemotes();
  const alwaysMount = !!rclone.getSetting(PrefsFields.PREFKEY_ALWAYS_MOUNT);
  
  // Wait a few seconds for network connection to stabilize
  setTimeout(() => {
    const restored = new Set();
    for (const [profile, state] of Object.entries(registry)) {
      if (profiles.includes(profile) && rclone.getStatus(profile) === ProfileStatus.DISCONNECTED) {
        if (state.syncType === ProfileStatus.MOUNTED) {
          rclone.log(profile, 'Restoring mount state...');
          rclone.mountProfile(profile, handleProfileStatusChange);
          restored.add(profile);
        } else if (state.syncType === ProfileStatus.WATCHED) {
          rclone.log(profile, 'Restoring watch state...');
          rclone.watchProfile(profile, handleProfileStatusChange);
          restored.add(profile);
        }
      }
    }

    // Also mount any profile explicitly marked with Auto-Mount on Startup
    for (const [profile, opts] of Object.entries(profileOptions)) {
      if (opts && opts.autoMount && profiles.includes(profile) && !restored.has(profile)) {
        if (rclone.getStatus(profile) === ProfileStatus.DISCONNECTED) {
          rclone.log(profile, 'Auto-mounting on startup...');
          rclone.mountProfile(profile, handleProfileStatusChange);
          restored.add(profile);
        }
      }
    }

    // Global "Always Mount" — mount every configured remote (may be slow / fail on unreachable networks)
    if (alwaysMount) {
      for (const profile of profiles) {
        if (!restored.has(profile) && rclone.getStatus(profile) === ProfileStatus.DISCONNECTED) {
          rclone.log(profile, 'Always-mount enabled: mounting...');
          rclone.mountProfile(profile, handleProfileStatusChange);
          restored.add(profile);
        }
      }
    }

    rebuildTrayMenu();
  }, delayMs);
}

// Update saved registry
function updateProfileRegistry(profile, status) {
  const registryStr = rclone.getSetting(PrefsFields.HIDDENKEY_PROFILE_REGISTRY) || '{}';
  let registry = {};
  try {
    registry = JSON.parse(registryStr);
  } catch (e) {}

  if (status === ProfileStatus.DISCONNECTED || status === ProfileStatus.DELETED) {
    delete registry[profile];
  } else {
    registry[profile] = { syncType: status };
  }

  rclone.setSetting(PrefsFields.HIDDENKEY_PROFILE_REGISTRY, JSON.stringify(registry));
}

// Show notification
function showNotification(title, body, onClick = null) {
  const notification = new Notification({
    title,
    body,
    icon: path.join(__dirname, 'icon.png')
  });
  if (onClick) {
    notification.on('click', onClick);
  }
  notification.show();
}

// Surface the Always-Mount trade-off as a one-time startup notification
// (replaces the old permanent warning banner on the Dashboard)
function notifyAlwaysMountActive() {
  setTimeout(() => {
    try {
      const alwaysMount = !!rclone.getSetting(PrefsFields.PREFKEY_ALWAYS_MOUNT);
      let autoMountCount = 0;
      try {
        const opts = JSON.parse(rclone.getSetting(PrefsFields.HIDDENKEY_PROFILE_OPTIONS) || '{}');
        autoMountCount = Object.values(opts).filter(o => o && o.autoMount).length;
      } catch (e) {}
      if (alwaysMount || autoMountCount > 0) {
        showNotification(
          'Always Mount is active',
          'Auto-mounted drives keep WinFsp handles open and can slow File Explorer if a server is unreachable (VPN/ISP down). Keep Always Mount only for the drives you actually need.'
        );
      }
    } catch (e) {}
  }, 9000);
}

// Profile status change callback
function handleProfileStatusChange(profile, status, message) {
  if (message) {
    rclone.log(profile, message);
  }

  if (status === ProfileStatus.MOUNTED) {
    rclone.createExplorerShortcut(profile);
  } else if (status === ProfileStatus.DISCONNECTED || status === ProfileStatus.ERROR || status === ProfileStatus.DELETED) {
    rclone.removeExplorerShortcut(profile);
  }

  if (status === ProfileStatus.ERROR) {
    showNotification(`${profile} Error`, message || 'An error occurred.');
  }

  updateProfileRegistry(profile, status);
  rebuildTrayMenu();

  // Send status update to renderer if settings window is open
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('profile-status-changed', { profile, status, message });
  }
}

// Dynamic tray menu builder
async function rebuildTrayMenu() {
  if (!tray) return;

  const contextMenu = new Menu();
  
  // App Title
  contextMenu.append(new MenuItem({ label: 'ANTI — BDIX & Cloud Streaming', enabled: false }));
  contextMenu.append(new MenuItem({ type: 'separator' }));

  // Dynamic Remotes List
  const remotes = await rclone.listRemotes();
  
  if (remotes.length === 0) {
    contextMenu.append(new MenuItem({ label: 'No remotes configured', enabled: false }));
  } else {
    remotes.forEach(profile => {
      const status = rclone.getStatus(profile);
      
      let statusLabel = 'Idle';
      if (status === ProfileStatus.MOUNTED) statusLabel = 'Mounted';
      else if (status === ProfileStatus.MOUNTING) statusLabel = 'Mounting...';
      else if (status === ProfileStatus.UNMOUNTING) statusLabel = 'Unmounting...';
      else if (status === ProfileStatus.WATCHED) statusLabel = 'Watched';
      else if (status === ProfileStatus.SYNCING) statusLabel = 'Syncing...';

      const submenu = new Menu();

      // Conditional menu options based on current status
      if (status === ProfileStatus.DISCONNECTED) {
        submenu.append(new MenuItem({
          label: 'Mount Drive',
          click: () => rclone.mountProfile(profile, handleProfileStatusChange)
        }));
        submenu.append(new MenuItem({
          label: 'Watch Folder',
          click: () => rclone.watchProfile(profile, handleProfileStatusChange)
        }));
        submenu.append(new MenuItem({
          label: 'Sync Now',
          click: () => rclone.syncProfile(profile, handleProfileStatusChange)
        }));
        submenu.append(new MenuItem({
          label: 'Reconnect Profile',
          click: () => rclone.reconnectProfile(profile)
        }));
        submenu.append(new MenuItem({ type: 'separator' }));
        submenu.append(new MenuItem({
          label: 'Delete Configuration',
          click: () => confirmDeleteProfile(profile)
        }));
      } else {
        submenu.append(new MenuItem({
          label: 'Disconnect',
          click: () => rclone.disengageProfile(profile, handleProfileStatusChange)
        }));
        submenu.append(new MenuItem({
          label: 'Open Folder',
          click: () => rclone.openFolder(profile)
        }));
        if (status === ProfileStatus.WATCHED) {
          submenu.append(new MenuItem({
            label: 'Sync Now',
            click: () => rclone.syncProfile(profile, handleProfileStatusChange)
          }));
        }
      }

      submenu.append(new MenuItem({ type: 'separator' }));
      submenu.append(new MenuItem({
        label: 'Show Log',
        click: () => showLogsDialog(profile)
      }));

      contextMenu.append(new MenuItem({
        label: `${profile} (${statusLabel})`,
        submenu: submenu
      }));
    });
  }

  contextMenu.append(new MenuItem({ type: 'separator' }));

  // Controls
  contextMenu.append(new MenuItem({
    label: 'Add Config',
    click: () => rclone.addConfig()
  }));

  contextMenu.append(new MenuItem({
    label: 'Open Dashboard',
    click: () => openSettingsWindow()
  }));

  contextMenu.append(new MenuItem({ type: 'separator' }));

  contextMenu.append(new MenuItem({
    label: 'Quit',
    click: () => {
      rclone.shutdown();
      app.quit();
    }
  }));

  tray.setContextMenu(contextMenu);
}

// Dialogs
function confirmDeleteProfile(profile) {
  dialog.showMessageBox({
    type: 'warning',
    title: 'Delete Configuration',
    message: `Are you sure you want to delete the configuration for "${profile}"?`,
    detail: 'This will delete the configuration profile in rclone. It cannot be undone.',
    buttons: ['Cancel', 'Delete'],
    defaultId: 0,
    cancelId: 0
  }).then(async res => {
    if (res.response === 1) {
      try {
        await rclone.deleteConfig(profile, handleProfileStatusChange);
      } catch (e) {
        // Error is already logged & handled in deleteConfig callback
      }
    }
  });
}

function showLogsDialog(profile) {
  const logContent = rclone.getLogs(profile) || 'No logs recorded yet.';
  dialog.showMessageBox({
    type: 'info',
    title: `${profile} Event Log`,
    message: `Logs for ${profile}:`,
    detail: logContent,
    buttons: ['Close']
  });
}

// Settings window management
function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore();
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 960,
    minHeight: 620,
    title: "ANTI — ANTI's Not Technically Illegal",
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));

  settingsWindow.on('closed', () => {
    settingsWindow = null;
  });

  // Remove menu from settings window
  settingsWindow.setMenu(null);
}

// IPC listeners for settings renderer
ipcMain.handle('get-all-settings', () => {
  const settings = {};
  for (const key of Object.keys(PrefsFields)) {
    const field = PrefsFields[key];
    settings[field] = rclone.getSetting(field);
  }
  return settings;
});

ipcMain.handle('set-setting', (event, { key, val }) => {
  rclone.setSetting(key, val);
  if (key === PrefsFields.PREFKEY_EXPLORER_NAV_PANE || key === PrefsFields.PREFKEY_BASE_MOUNT_PATH) {
    rclone.syncExplorerNavPane();
  }
  return { success: true };
});

ipcMain.handle('browse-file', async (event, defaultPath) => {
  const res = await dialog.showOpenDialog(settingsWindow, {
    title: 'Select rclone.conf File',
    defaultPath: defaultPath || undefined,
    properties: ['openFile'],
    filters: [
      { name: 'Rclone Config', extensions: ['conf', 'ini'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('browse-folder', async (event, defaultPath) => {
  const res = await dialog.showOpenDialog(settingsWindow, {
    title: 'Select Base Mount Folder',
    defaultPath: defaultPath || undefined,
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('sync-explorer-nav-pane', () => {
  return rclone.syncExplorerNavPane();
});

ipcMain.handle('disconnect-all-profiles', () => {
  rclone.disconnectAll(handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('open-base-mount-folder', () => {
  rclone.openBaseMountFolder();
  return { success: true };
});

ipcMain.handle('list-mount-dir', (event, { profile, relPath }) => {
  return rclone.listMountedDirectory(profile, relPath || '');
});

ipcMain.handle('download-remote-path', async (event, { profile, relPath, destFolder }) => {
  return rclone.downloadRemotePath(profile, relPath || '', destFolder, (line) => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('download-progress', { profile, relPath, line });
    }
  });
});

ipcMain.handle('extract-archive', async (event, { profile, relPath, destFolder }) => {
  return rclone.extractArchiveToLocal(profile, relPath || '', destFolder);
});

// --- Steam x Netflix Media & Games Hub IPC Handlers ---
ipcMain.handle('get-catalog-sources', (event, hubType) => {
  return rclone.getCatalogSources(hubType);
});

ipcMain.handle('browse-catalog-source', async (event, { url, options }) => {
  if (process.argv.includes('--run-tests') || process.argv.includes('--capture-docs')) {
    const isGames = String(url || '').toLowerCase().includes('game') || String(url || '').toLowerCase().includes('ftp-5');
    if (isGames) {
      return {
        success: true,
        url,
        skipSsl: false,
        subGroups: [],
        items: [
          { name: 'Elden Ring Shadow of the Erdtree (2024) [PC]', cleanTitle: 'Elden Ring Shadow of the Erdtree', year: '2024', quality: 'PC Repack', url: 'http://172.16.50.8/DHAKA-FLIX-8/PC%20Games/Elden%20Ring/', isDir: true, sizeText: '64.2 GB' },
          { name: 'Cyberpunk 2077 Ultimate Edition (2023) [PC]', cleanTitle: 'Cyberpunk 2077 Ultimate Edition', year: '2023', quality: 'PC GOG', url: 'http://172.16.50.8/DHAKA-FLIX-8/PC%20Games/Cyberpunk%202077/', isDir: true, sizeText: '78.5 GB' },
          { name: 'The Witcher 3 Wild Hunt Complete (2022) [PC]', cleanTitle: 'The Witcher 3 Wild Hunt Complete', year: '2022', quality: 'PC Repack', url: 'http://172.16.50.8/DHAKA-FLIX-8/PC%20Games/Witcher%203/', isDir: true, sizeText: '45.1 GB' },
          { name: 'Grand Theft Auto V Enhanced (2025) [PC]', cleanTitle: 'Grand Theft Auto V Enhanced', year: '2025', quality: 'PC ISO', url: 'http://172.16.50.8/DHAKA-FLIX-8/PC%20Games/GTA%20V/', isDir: true, sizeText: '92.4 GB' }
        ]
      };
    }
    return {
      success: true,
      url,
      skipSsl: false,
      subGroups: [{ name: '(2026)', url }, { name: '(2025)', url }, { name: '(1995)', url }],
      items: [
        { name: 'A Walk in the Clouds (1995) 720p', cleanTitle: 'A Walk in the Clouds', year: '1995', quality: '720p BluRay', url: 'http://172.16.50.7/DHAKA-FLIX-7/English%20Movies/%281995%29/A%20Walk%20in%20the%20Clouds%20%281995%29%20720p/', isDir: true, sizeText: '891.5 MB' },
        { name: 'Interstellar (2014) 1080p BluRay', cleanTitle: 'Interstellar', year: '2014', quality: '1080p BluRay', url: 'http://172.16.50.14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/Interstellar/', isDir: true, sizeText: '2.8 GB' },
        { name: 'Inception (2010) 1080p BluRay', cleanTitle: 'Inception', year: '2010', quality: '1080p BluRay', url: 'http://172.16.50.14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/Inception/', isDir: true, sizeText: '2.4 GB' },
        { name: 'Dune Part Two (2024) 1080p WEB-DL', cleanTitle: 'Dune Part Two', year: '2024', quality: '1080p WEB-DL', url: 'http://172.16.50.14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/Dune%20Part%20Two/', isDir: true, sizeText: '3.1 GB' }
      ]
    };
  }
  return rclone.browseCatalogSource(url, options || {});
});

ipcMain.handle('inspect-catalog-folder', async (event, folderUrl) => {
  if (process.argv.includes('--run-tests') || process.argv.includes('--capture-docs')) {
    const isWalk = String(folderUrl || '').includes('Walk');
    const isGame = String(folderUrl || '').toLowerCase().includes('pc%20games');
    if (isGame) {
      return {
        success: true,
        url: folderUrl,
        skipSsl: false,
        posterUrl: null,
        videos: [],
        archives: [
          { name: 'Game.part1.rar', url: folderUrl + 'Game.part1.rar', sizeText: '4.0 GB' },
          { name: 'Game.part2.rar', url: folderUrl + 'Game.part2.rar', sizeText: '4.0 GB' }
        ],
        subFolders: [],
        otherFiles: [],
        primarySize: '64.2 GB',
        primaryQuality: 'PC Repack',
        hasMultiPartRar: true
      };
    }
    return {
      success: true,
      url: folderUrl,
      skipSsl: false,
      posterUrl: isWalk ? 'http://172.16.50.7/DHAKA-FLIX-7/English%20Movies/%281995%29/A%20Walk%20in%20the%20Clouds%20%281995%29%20720p/a_AL_.jpg' : null,
      videos: [
        {
          name: isWalk ? 'A.Walk.in.the.Clouds.1995.720p.BluRay.x264.850MB-Pahe.in.mkv' : 'Movie.1080p.BluRay.mkv',
          url: folderUrl + (isWalk ? 'A.Walk.in.the.Clouds.1995.720p.BluRay.x264.850MB-Pahe.in.mkv' : 'Movie.1080p.BluRay.mkv'),
          sizeText: isWalk ? '891.5 MB' : '2.8 GB',
          cleanTitle: isWalk ? 'A Walk in the Clouds' : 'Feature Film',
          quality: isWalk ? '720p BluRay' : '1080p BluRay'
        }
      ],
      archives: [],
      subFolders: [],
      otherFiles: [],
      primarySize: isWalk ? '891.5 MB' : '2.8 GB',
      primaryQuality: isWalk ? '720p BluRay' : '1080p BluRay',
      hasMultiPartRar: false
    };
  }
  return rclone.inspectCatalogFolder(folderUrl);
});

ipcMain.handle('stream-direct-url', async (event, { url, skipSsl }) => {
  const res = rclone.streamUrlInMediaPlayer(url, !!skipSsl);
  if (!res.success && res.fallbackUrl) {
    shell.openExternal(res.fallbackUrl);
    return { success: true, player: 'Browser' };
  }
  return res;
});

ipcMain.handle('start-hub-download', async (event, payload) => {
  return rclone.startHttpDownloadAndUnpack(payload, (progress) => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('hub-download-progress', progress);
    }
  });
});

ipcMain.handle('cancel-hub-download', () => {
  return rclone.cancelActiveDownloadTask();
});

ipcMain.handle('open-local-path', (event, targetPath) => {
  if (targetPath && fs.existsSync(targetPath)) {
    shell.openPath(targetPath);
    return { success: true };
  }
  return { success: false, error: 'Path does not exist.' };
});

ipcMain.handle('run-downloaded-setup', (event, localFolder) => {
  return rclone.runDownloadedSetup(localFolder);
});

ipcMain.handle('get-free-disk-space', (event, targetDir) => {
  return rclone.getFreeDiskSpace(targetDir || rclone.getSetting(PrefsFields.PREFKEY_DEFAULT_DOWNLOAD_PATH));
});

ipcMain.handle('open-in-media-player', async (event, payload) => {
  const profile = typeof payload === 'string' ? payload : payload.profile;
  const relPath = typeof payload === 'string' ? '' : (payload.relPath || '');
  const res = rclone.openInMediaPlayer(profile, relPath);
  if (!res.success && res.fallbackPath) {
    // Fall back to Windows default associated player for individual files
    const errStr = await shell.openPath(res.fallbackPath);
    if (!errStr) {
      return { success: true, player: 'Default Player' };
    }
    return { success: false, error: errStr };
  }
  return res;
});

ipcMain.handle('get-all-mount-stats', async () => {
  if (process.argv.includes('--run-tests')) {
    return {};
  }
  return rclone.getAllMountStats();
});

ipcMain.handle('save-custom-ftp-server', (event, entry) => {
  const list = rclone.addCustomFtpServer(entry);
  return { success: true, count: list.length };
});

ipcMain.handle('delete-custom-ftp-server', (event, url) => {
  const list = rclone.removeCustomFtpServer(url);
  return { success: true, count: list.length };
});

ipcMain.handle('export-ftp-servers', async () => {
  const res = await dialog.showSaveDialog(settingsWindow, {
    title: 'Export ANTI FTP Server List',
    defaultPath: 'anti-ftp-servers.json',
    filters: [{ name: 'JSON Files', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePath) return { success: false, canceled: true };
  try {
    const custom = rclone.getCustomFtpServers();
    const payload = {
      app: 'ANTI',
      exportedAt: new Date().toISOString(),
      servers: custom.length > 0 ? custom : BDIX_FTP_CATALOG
    };
    fs.writeFileSync(res.filePath, JSON.stringify(payload, null, 2), 'utf8');
    return { success: true, path: res.filePath, count: payload.servers.length };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('import-ftp-servers', async () => {
  const res = await dialog.showOpenDialog(settingsWindow, {
    title: 'Import ANTI FTP Server List (JSON)',
    properties: ['openFile'],
    filters: [{ name: 'JSON Files', extensions: ['json'] }]
  });
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) return { success: false, canceled: true };
  try {
    const raw = fs.readFileSync(res.filePaths[0], 'utf8');
    const parsed = JSON.parse(raw);
    const entries = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.servers) ? parsed.servers : null);
    if (!entries) {
      throw new Error('Invalid JSON format. Expected an array or { "servers": [...] }.');
    }
    const merged = rclone.importCustomFtpServers(entries);
    return { success: true, importedCount: entries.length, totalCustom: merged.length };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('list-remotes', () => {
  return rclone.listRemotes();
});

ipcMain.handle('get-version', () => {
  return rclone.getRcVersion();
});

ipcMain.handle('is-winfsp-installed', () => {
  return rclone.isWinFspInstalled();
});

ipcMain.handle('install-winfsp', () => {
  rclone.installWinFsp();
  return { success: true };
});

ipcMain.handle('get-profile-status', (event, profile) => {
  return rclone.getStatus(profile);
});

ipcMain.handle('backup-profile', (event, profile) => {
  try {
    const configPath = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    const baseMountPath = rclone.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const destinationFolder = path.join(baseMountPath, profile);
    if (!fs.existsSync(destinationFolder)) {
      fs.mkdirSync(destinationFolder, { recursive: true });
    }
    const destinationPath = path.join(destinationFolder, '.rclone.conf');
    fs.copyFileSync(configPath, destinationPath);
    rclone.log(profile, `Config backup created at ${destinationPath}`);
    return { success: true };
  } catch (e) {
    rclone.log(profile, `Backup failed: ${e.message}`);
    return { success: false, error: e.message };
  }
});

ipcMain.handle('restore-profile', async (event, profile) => {
  try {
    const configPath = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    const copytoCmd = rclone.getSetting(PrefsFields.PREFKEY_RC_COPYTO);
    const { exe, args, env } = rclone.runCmd(copytoCmd, {
      profile,
      source: '/.rclone.conf',
      destination: configPath
    });
    
    rclone.log(profile, `Restoring config from remote...`);
    const { spawn } = require('child_process');
    
    return new Promise((resolve) => {
      const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrData = '';
      child.stderr.on('data', (data) => {
        stderrData += data.toString();
      });
      child.on('close', (code) => {
        if (code === 0) {
          rclone.log(profile, `Config restored successfully to ${configPath}`);
          resolve({ success: true });
        } else {
          const errMsg = stderrData || `Exit code ${code}`;
          rclone.log(profile, `Restore failed: ${errMsg}`);
          resolve({ success: false, error: errMsg });
        }
      });
      child.on('error', (err) => {
        rclone.log(profile, `Restore failed: ${err.message}`);
        resolve({ success: false, error: err.message });
      });
    });
  } catch (e) {
    rclone.log(profile, `Restore failed: ${e.message}`);
    return { success: false, error: e.message };
  }
});

// Raw Configuration Editor IPC handlers
ipcMain.handle('read-config-file', async () => {
  try {
    const configPath = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    if (!configPath) {
      throw new Error('Config file path is not configured.');
    }
    if (!fs.existsSync(configPath)) {
      const dir = path.dirname(configPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(configPath, '', 'utf8');
      return '';
    }
    return fs.readFileSync(configPath, 'utf8');
  } catch (e) {
    console.error('Error reading config file:', e);
    throw e;
  }
});

ipcMain.handle('write-config-file', async (event, content) => {
  try {
    const configPath = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    if (!configPath) {
      throw new Error('Config file path is not configured.');
    }
    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(configPath, content, 'utf8');
    await rebuildTrayMenu();
    return { success: true };
  } catch (e) {
    console.error('Error writing config file:', e);
    return { success: false, error: e.message };
  }
});

// Interactive Remote Configuration Wizard IPC handlers
ipcMain.handle('list-remotes-with-details', async () => {
  return rclone.listRemotesWithDetails();
});

ipcMain.handle('get-providers', async () => {
  return rclone.getProviders();
});

ipcMain.handle('run-oauth-authorize', async (event, { provider, clientId, clientSecret }) => {
  if (process.argv.includes('--run-tests')) {
    // Return mock token JSON immediately after a short delay
    await new Promise(resolve => setTimeout(resolve, 500));
    return { success: true, token: '{"access_token":"mock-token-1234"}' };
  }
  return rclone.runAuthorize(provider, clientId, clientSecret, (url) => {
    shell.openExternal(url);
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('oauth-url-received', url);
    }
  });
});

ipcMain.handle('cancel-oauth-authorize', async () => {
  return rclone.cancelActiveAuthorize();
});

ipcMain.handle('obscure-password', async (event, password) => {
  try {
    const obscured = await rclone.obscurePassword(password);
    return { success: true, obscured };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('delete-remote', async (event, profile) => {
  try {
    await rclone.deleteConfig(profile, handleProfileStatusChange);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('mount-profile', (event, profile) => {
  rclone.mountProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('unmount-profile', (event, profile) => {
  rclone.unmountProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('watch-profile', (event, profile) => {
  rclone.watchProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('unwatch-profile', (event, profile) => {
  rclone.unwatchProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('sync-profile', (event, profile) => {
  rclone.syncProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('disengage-profile', (event, profile) => {
  rclone.disengageProfile(profile, handleProfileStatusChange);
  return { success: true };
});

ipcMain.handle('open-folder', (event, profile) => {
  rclone.openFolder(profile);
  return { success: true };
});

ipcMain.handle('show-profile-logs', (event, profile) => {
  showLogsDialog(profile);
  return { success: true };
});

ipcMain.handle('get-profile-logs', (event, profile) => {
  return rclone.getLogs(profile) || 'No logs recorded yet.';
});

ipcMain.handle('clear-profile-logs', (event, profile) => {
  if (rclone && rclone.logs) {
    rclone.logs[profile] = [];
  }
  return { success: true };
});

ipcMain.handle('test-profile', async (event, profile) => {
  if (process.argv.includes('--run-tests')) {
    return {
      success: true,
      itemCount: 2,
      message: 'Connected! Found 2 top-level folder(s).'
    };
  }
  return rclone.testProfile(profile);
});

ipcMain.handle('scan-ftp-servers', async () => {
  if (process.argv.includes('--run-tests') || process.argv.includes('--capture-docs')) {
    return [
      {
        id: 'sam-english-movies',
        name: 'English Movies',
        group: 'Sam Online (DhakaFlix)',
        url: 'http://172.16.50.7/DHAKA-FLIX-7/English%20Movies/',
        online: true,
        latencyMs: 8,
        skipSsl: false,
        mountable: true,
        subLinks: []
      },
      {
        id: 'sam-english-1080p',
        name: 'English Movies (1080p)',
        group: 'Sam Online (DhakaFlix)',
        url: 'http://172.16.50.14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/',
        online: true,
        latencyMs: 9,
        skipSsl: false,
        mountable: true,
        subLinks: []
      },
      {
        id: 'sam-hindi-movies',
        name: 'Hindi Movies',
        group: 'Sam Online (DhakaFlix)',
        url: 'http://172.16.50.14/DHAKA-FLIX-14/Hindi%20Movies/',
        online: true,
        latencyMs: 11,
        skipSsl: false,
        mountable: true,
        subLinks: []
      },
      {
        id: 'sam-tv-web-series',
        name: 'TV & WEB Series',
        group: 'Sam Online (DhakaFlix)',
        url: 'http://172.16.50.12/DHAKA-FLIX-12/TV-WEB-Series/',
        online: true,
        latencyMs: 12,
        skipSsl: false,
        mountable: true,
        subLinks: []
      },
      {
        id: 'ftpbd-tv-series',
        name: 'English & Foreign TV Series',
        group: 'FTPBD',
        url: 'https://server4.ftpbd.net/FTP-4/English-Foreign-TV-Series/',
        online: true,
        latencyMs: 24,
        skipSsl: true,
        mountable: true,
        subLinks: []
      },
      {
        id: 'ftpbd-ftp2',
        name: 'FTP-2 (English & Foreign Movies)',
        group: 'FTPBD',
        url: 'http://server2.ftpbd.net/FTP-2/',
        online: true,
        latencyMs: 27,
        skipSsl: false,
        mountable: true,
        subLinks: [
          { id: 'ftpbd-ftp2-english', name: 'English Movies', url: 'http://server2.ftpbd.net/FTP-2/English%20Movies/' },
          { id: 'ftpbd-ftp2-animation', name: 'Animation Movies', url: 'http://server2.ftpbd.net/FTP-2/Animation%20Movies/' }
        ]
      },
      {
        id: 'circleftp-index',
        name: 'Circle FTP Index',
        group: 'Circle FTP',
        url: 'http://index.circleftp.net/',
        online: false,
        error: 'Timed out',
        subLinks: []
      }
    ];
  }
  return rclone.scanFtpServers();
});

ipcMain.handle('probe-custom-ftp', async (event, url) => {
  if (process.argv.includes('--run-tests')) {
    return {
      id: 'custom-ftp',
      name: 'Custom FTP',
      group: 'Custom',
      url,
      online: true,
      latencyMs: 15,
      skipSsl: false,
      mountable: true
    };
  }
  const cleanUrl = (url || '').trim();
  let hostLabel = 'custom-ftp';
  try {
    hostLabel = new URL(cleanUrl).hostname.replace(/[^a-zA-Z0-9_-]/g, '-');
  } catch (e) {}
  return rclone.probeHttpServer({
    id: hostLabel,
    name: hostLabel,
    group: 'Custom',
    url: cleanUrl
  }, 5000);
});


// Allow self-signed/expired HTTPS BDIX poster images (e.g. ftpbd.net) in renderer <img>
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  try {
    const host = new URL(url).hostname;
    if (host.endsWith('ftpbd.net') || host.endsWith('circleftp.net') || host.endsWith('discoveryftp.net') || /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host)) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch (e) {}
  callback(false);
});

// App lifecycle
app.whenReady().then(async () => {
  if (process.argv.includes('--run-tests')) {
    runTests();
    return;
  }
  if (process.argv.includes('--capture-docs')) {
    captureDocScreenshots();
    return;
  }

  rclone = new RcloneHelper();
  // Pre-fetch providers list to populate the cache
  rclone.getProviders().catch(err => console.error('Failed to pre-fetch providers:', err));
  // Ensure Windows File Explorer Navigation Pane reflects user preference
  rclone.syncExplorerNavPane();

  tray = new Tray(path.join(__dirname, 'icon.png'));
  tray.setToolTip("ANTI — ANTI's Not Technically Illegal");
  tray.on('click', () => {
    openSettingsWindow();
  });
  
  checkAutoStart();
  checkWinFsp();
  await rebuildTrayMenu();
  restoreProfilesState(5000);
  notifyAlwaysMountActive();

  // Auto-reconnect mounts after Windows sleep/wake
  powerMonitor.on('resume', () => {
    rclone.log('System', 'System resumed from sleep — checking mounted drives...');
    restoreProfilesState(4000);
  });

  // Open dashboard on normal launch unless started silently with --hidden
  if (!process.argv.includes('--hidden')) {
    openSettingsWindow();
  }

  // Watch configuration file for external changes
  rclone.monitorConfigFile(() => {
    rebuildTrayMenu();
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.webContents.send('config-changed');
    }
  });
});

async function runTests() {
  console.log('--- STARTING INTEGRATION TESTS ---');
  rclone = new RcloneHelper();
  const originalConfigPathSetting = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
  
  // Backup existing config
  const testConfPath = 'd:\\Rclone\\Rclone.conf';
  let originalConfContent = '';
  if (fs.existsSync(testConfPath)) {
    originalConfContent = fs.readFileSync(testConfPath, 'utf8');
  }
  fs.writeFileSync(testConfPath, '', 'utf8');
  
  // Override config path
  rclone.setSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH, testConfPath);
  
  // Open settings window
  openSettingsWindow();
  
  settingsWindow.webContents.on('did-finish-load', async () => {
    try {
      console.log('Settings window loaded. Injecting test script...');
      
      const result = await settingsWindow.webContents.executeJavaScript(`
        (async () => {
          const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
          const click = id => document.getElementById(id).click();
          const setValue = (id, val) => {
            const el = document.getElementById(id);
            el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          
          // Verify tab opens
          click('tab-remotes');
          await delay(1000);
          
          // Check add remote modal opens
          click('btn-add-remote');
          await delay(500);
          if (document.getElementById('config-editor-modal').style.display === 'none') {
            throw new Error('Add Remote modal did not open');
          }
          
          // Check type input tag type
          const typeInput = document.getElementById('editor-remote-type');
          if (typeInput.tagName.toLowerCase() !== 'input' || typeInput.type !== 'text') {
            throw new Error('Storage Provider Type is not a text input field');
          }
          
          // Type sftp and verify fields render
          setValue('editor-remote-name', 'test-sftp');
          setValue('editor-remote-type', 'sftp');
          await delay(1500); // Wait for providers list and rendering
          
          const hostInput = document.getElementById('field-host');
          if (!hostInput) {
            throw new Error('SFTP host field was not rendered');
          }
          
          // Fill inputs (including password)
          setValue('field-host', '127.0.0.1');
          setValue('field-user', 'testuser');
          setValue('field-pass', 'mypassword123');
          await delay(500);
          
          // Save remote
          click('btn-editor-save');
          await delay(2000); // Wait for save and password obscure
          
          if (document.getElementById('config-editor-modal').style.display !== 'none') {
            throw new Error('Modal did not close after saving');
          }
          
          // Verify card created in renderer list
          const cards = document.querySelectorAll('.remote-card');
          let foundCard = false;
          cards.forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-sftp') {
              foundCard = true;
            }
          });
          if (!foundCard) {
            throw new Error('test-sftp remote card was not found in the dashboard list');
          }
          
          // Read config file and verify contents & password obscuring
          const confContent = await ipcRenderer.invoke('read-config-file');
          if (!confContent.includes('[test-sftp]')) {
            throw new Error('test-sftp section not written to rclone.conf');
          }
          if (!confContent.includes('host = 127.0.0.1')) {
            throw new Error('host field value incorrect in config');
          }
          if (confContent.includes('pass = mypassword123')) {
            throw new Error('Password was saved in plain-text (not obscured!)');
          }
          const passMatch = confContent.match(/pass = ([^\\n]+)/);
          if (!passMatch) {
            throw new Error('pass field not found in rclone.conf');
          }
          const obscuredPassVal = passMatch[1].trim();
          
          // Edit the remote test-sftp
          let editBtn = null;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-sftp') {
              editBtn = card.querySelector('.btn-secondary'); // Edit is first button
            }
          });
          if (!editBtn) {
            throw new Error('Edit button for test-sftp card not found');
          }
          editBtn.click();
          await delay(1000);
          
          // Verify fields prefilled correctly
          if (document.getElementById('editor-remote-name').value !== 'test-sftp') {
            throw new Error('Name field not prefilled correctly');
          }
          if (document.getElementById('editor-remote-type').value !== 'sftp') {
            throw new Error('Type field not prefilled correctly');
          }
          if (document.getElementById('field-user').value !== 'testuser') {
            throw new Error('User field not prefilled correctly');
          }
          if (document.getElementById('field-pass').value !== obscuredPassVal) {
            throw new Error('Password field did not load the obscured value');
          }
          
          // Edit user without touching password
          setValue('field-user', 'newuser');
          await delay(500);
          click('btn-editor-save');
          await delay(2000);
          
          // Verify it did not re-obscure password (preserved original value)
          const confContent2 = await ipcRenderer.invoke('read-config-file');
          if (!confContent2.includes('user = newuser')) {
            throw new Error('User did not update to "newuser" after edit');
          }
          const passMatch2 = confContent2.match(/pass = ([^\\n]+)/);
          if (!passMatch2 || passMatch2[1].trim() !== obscuredPassVal) {
            throw new Error('Password was double-obscured or changed: ' + (passMatch2 ? passMatch2[1] : 'none'));
          }
          
          // Verify case insensitivity in Provider Type matching
          click('btn-add-remote');
          await delay(500);
          setValue('editor-remote-name', 'test-casing');
          setValue('editor-remote-type', 'SFTP');
          await delay(1500);
          if (!document.getElementById('field-host')) {
            throw new Error('Provider type casing matching (SFTP) failed to render form');
          }
          click('btn-editor-cancel');
          await delay(500);
          
          // Verify OAuth helper rendering and token autofill
          click('btn-add-remote');
          await delay(500);
          setValue('editor-remote-name', 'test-drive');
          setValue('editor-remote-type', 'drive');
          await delay(1500);
          
          const tokenInput = document.getElementById('field-token');
          if (!tokenInput) {
            throw new Error('token input field not rendered for Google Drive');
          }
          const authBtn = tokenInput.nextElementSibling;
          if (!authBtn || authBtn.tagName.toLowerCase() !== 'button' || authBtn.innerText !== 'Authorize in Browser') {
            throw new Error('Authorize in Browser helper button not rendered');
          }
          
          // Click Authorize and verify overlay & autofill
          authBtn.click();
          await delay(1500); // Wait for mock-oauth callback
          if (tokenInput.value !== '{"access_token":"mock-token-1234"}') {
            throw new Error('OAuth token was not auto-filled: ' + tokenInput.value);
          }
          if (document.getElementById('oauth-waiting-overlay').style.display !== 'none') {
            throw new Error('OAuth overlay did not close');
          }
          click('btn-editor-cancel');
          await delay(500);
          
          // Verify Delete Remote functionality
          window.confirm = () => true;
          let deleteBtn = null;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-sftp') {
              deleteBtn = Array.from(card.querySelectorAll('button')).find(btn => btn.innerText === 'Delete');
            }
          });
          if (!deleteBtn) {
            throw new Error('Delete button for test-sftp not found');
          }
          deleteBtn.click();
          await delay(1500);
          
          const confContent3 = await ipcRenderer.invoke('read-config-file');
          if (confContent3.includes('[test-sftp]')) {
            throw new Error('test-sftp was not deleted from rclone.conf');
          }
          
          // --- Custom Provider Flow Integration Tests ---
          console.log('Testing custom provider flow...');
          click('btn-add-remote');
          await delay(500);
          
          // Click "Other / Custom" card
          click('provider-card-custom');
          await delay(500);
          
          // Verify custom container is displayed
          const customContainer = document.getElementById('custom-provider-select-container');
          if (!customContainer || customContainer.style.display === 'none') {
            throw new Error('Custom provider select container is not visible after clicking "Other / Custom" card');
          }
          
          // Verify custom provider search filter
          const customSearch = document.getElementById('custom-provider-search');
          if (!customSearch) {
            throw new Error('Custom provider search input not found');
          }
          setValue('custom-provider-search', 'http');
          await delay(300);

          // Select "http" from custom dropdown
          setValue('custom-provider-select', 'http');
          await delay(1500); // Wait for providers details and rendering
          
          const urlInput = document.getElementById('field-url');
          if (!urlInput) {
            throw new Error('HTTP url field was not rendered for custom http provider');
          }
          
          setValue('editor-remote-name', 'test-custom-http');
          setValue('field-url', 'http://example.com/files');
          click('editor-remote-skip-ssl'); // Check SSL bypass
          click('editor-remote-auto-mount'); // Check Auto-Mount on Startup
          await delay(500);
          
          // Save custom remote
          click('btn-editor-save');
          await delay(2000);

          // Verify options registry saved correctly
          const opts = await ipcRenderer.invoke('get-all-settings').then(s => s['hiddenkey013-profile-options']);
          const parsedOpts = opts ? JSON.parse(opts) : {};
          if (!parsedOpts['test-custom-http'] || !parsedOpts['test-custom-http'].skipSsl || !parsedOpts['test-custom-http'].autoMount) {
            throw new Error('SSL bypass or Auto-Mount option was not saved to hiddenkey013-profile-options registry');
          }
          
          // Verify remote card created
          let foundCustomCard = false;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-custom-http') {
              foundCustomCard = true;
            }
          });
          if (!foundCustomCard) {
            throw new Error('test-custom-http remote card was not found in the dashboard list');
          }
          
          // Verify rclone.conf contents
          const customConf = await ipcRenderer.invoke('read-config-file');
          if (!customConf.includes('[test-custom-http]')) {
            throw new Error('test-custom-http section not written to rclone.conf');
          }
          if (!customConf.includes('url = http://example.com/files')) {
            throw new Error('url field value incorrect in config for custom http remote');
          }
          if (!customConf.includes('type = http')) {
            throw new Error('type field incorrect in config for custom http remote');
          }
          
          // Edit the custom remote
          let editCustomBtn = null;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-custom-http') {
              editCustomBtn = card.querySelector('.btn-secondary'); // Edit is first button
            }
          });
          if (!editCustomBtn) {
            throw new Error('Edit button for test-custom-http not found');
          }
          editCustomBtn.click();
          await delay(1000);
          
          // Check that name, custom select, and checkbox load/disabled states
          if (document.getElementById('editor-remote-name').disabled !== true) {
            throw new Error('Name input is not disabled in edit mode for custom remote');
          }
          if (document.getElementById('custom-provider-select').disabled !== true) {
            throw new Error('Custom provider select dropdown is not disabled in edit mode');
          }
          if (document.getElementById('field-url').value !== 'http://example.com/files') {
            throw new Error('URL input not prefilled correctly in edit mode for custom remote');
          }
          if (document.getElementById('editor-remote-skip-ssl').checked !== true) {
            throw new Error('SSL bypass checkbox was not prefilled correctly in edit mode');
          }
          
          // Modify URL field and save
          setValue('field-url', 'http://example.com/newfiles');
          await delay(500);
          click('btn-editor-save');
          await delay(2000);
          
          // Verify URL updated in rclone.conf
          const customConf2 = await ipcRenderer.invoke('read-config-file');
          if (!customConf2.includes('url = http://example.com/newfiles')) {
            throw new Error('url did not update in config after editing custom remote');
          }
          
          // Verify Test Connection button on card works
          let testCustomBtn = null;
          let logsCustomBtn = null;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-custom-http') {
              testCustomBtn = Array.from(card.querySelectorAll('button')).find(btn => btn.innerText === 'Test');
              logsCustomBtn = Array.from(card.querySelectorAll('button')).find(btn => btn.innerText === 'Logs');
            }
          });
          if (!testCustomBtn) {
            throw new Error('Test button for test-custom-http not found');
          }
          testCustomBtn.click();
          await delay(800);

          if (!logsCustomBtn) {
            throw new Error('Logs button for test-custom-http not found');
          }
          logsCustomBtn.click();
          await delay(500);
          if (document.getElementById('log-viewer-modal').style.display === 'none') {
            throw new Error('In-app Log Viewer modal did not open');
          }
          click('btn-logs-close');
          await delay(300);

          // Delete test-custom-http
          let deleteCustomBtn = null;
          document.querySelectorAll('.remote-card').forEach(card => {
            if (card.querySelector('.remote-card-name').innerText === 'test-custom-http') {
              deleteCustomBtn = Array.from(card.querySelectorAll('button')).find(btn => btn.innerText === 'Delete');
            }
          });
          if (!deleteCustomBtn) {
            throw new Error('Delete button for test-custom-http not found');
          }
          deleteCustomBtn.click();
          await delay(1500);
          
          // Verify deletion in config
          const customConf3 = await ipcRenderer.invoke('read-config-file');
          if (customConf3.includes('[test-custom-http]')) {
            throw new Error('test-custom-http was not deleted from rclone.conf');
          }
          
          // Verify deletion in options registry
          const optsAfterDelete = await ipcRenderer.invoke('get-all-settings').then(s => s['hiddenkey013-profile-options']);
          if (optsAfterDelete && optsAfterDelete.includes('test-custom-http')) {
            throw new Error('SSL bypass option registry entry was not deleted after profile deletion');
          }

          // --- One-Click FTP Integration Test ---
          click('btn-one-click-ftp');
          await delay(800);
          if (document.getElementById('one-click-ftp-modal').style.display === 'none') {
            throw new Error('One-Click FTP modal did not open');
          }
          const ftpItems = document.querySelectorAll('.ftp-server-item');
          if (ftpItems.length < 2) {
            throw new Error('One-Click FTP scan did not render discovered server items');
          }
          // Verify One-Click FTP category search filter
          setValue('ftp-category-search', 'hindi');
          await delay(300);
          const filteredFtpItems = document.querySelectorAll('.ftp-server-item');
          if (filteredFtpItems.length !== 1) {
            throw new Error('One-Click FTP category filter did not narrow results: ' + filteredFtpItems.length);
          }
          setValue('ftp-category-search', '');
          click('btn-ftp-close');
          await delay(300);

          // Verify contextual footer visibility (hidden on Dashboard/Guide, visible on Settings)
          const footer = document.querySelector('.footer-actions');
          if (footer && window.getComputedStyle(footer).display !== 'none') {
            throw new Error('Settings footer should be hidden on Dashboard tab');
          }
          click('tab-guide');
          await delay(400);
          if (footer && window.getComputedStyle(footer).display !== 'none') {
            throw new Error('Settings footer should be hidden on Guide tab');
          }
          click('tab-general');
          await delay(400);
          if (footer && window.getComputedStyle(footer).display === 'none') {
            throw new Error('Settings footer should be visible on Settings tab');
          }

          // --- Steam x Netflix Movies & Series + Games Hub Integration Tests ---
          click('tab-movies');
          await delay(1000);
          const movieCards = document.querySelectorAll('#movies-poster-grid .poster-card-v2');
          if (movieCards.length < 2) {
            throw new Error('Movies & Series hub did not render poster cards');
          }
          movieCards[0].click();
          await delay(600);
          const movieSelTitle = document.getElementById('movies-selected-title')?.innerText || '';
          if (!movieSelTitle.includes('Walk in the Clouds')) {
            throw new Error('Movies right inspector did not populate selected movie: ' + movieSelTitle);
          }

          click('tab-games');
          await delay(1000);
          const gameCards = document.querySelectorAll('#games-poster-grid .poster-card-v2');
          if (gameCards.length < 2) {
            throw new Error('Games hub did not render game poster cards');
          }
          gameCards[0].click();
          await delay(600);
          const gameSelTitle = document.getElementById('games-selected-title')?.innerText || '';
          if (!gameSelTitle.includes('Elden Ring')) {
            throw new Error('Games right inspector did not populate selected game: ' + gameSelTitle);
          }
          
          return 'SUCCESS';
        })()
      `);
      
      console.log('Integration test result:', result);
      if (result === 'SUCCESS') {
        console.log('--- ALL INTEGRATION TESTS PASSED ---');
        cleanUpAndExit(0);
      } else {
        console.error('--- INTEGRATION TEST FAILED ---');
        cleanUpAndExit(1);
      }
    } catch (err) {
      console.error('--- INTEGRATION TEST FAILED with error: ---');
      console.error(err);
      cleanUpAndExit(1);
    }
  });
  
  function cleanUpAndExit(code) {
    try {
      if (originalConfigPathSetting) {
        rclone.setSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH, originalConfigPathSetting);
      }
      if (originalConfContent) {
        fs.writeFileSync(testConfPath, originalConfContent, 'utf8');
      } else if (fs.existsSync(testConfPath)) {
        fs.unlinkSync(testConfPath);
      }
    } catch (e) {
      console.error('Failed to clean up test config file:', e);
    }
    app.exit(code);
  }
}

async function captureDocScreenshots() {
  console.log('--- CAPTURING DOCUMENTATION SCREENSHOTS ---');
  rclone = new RcloneHelper();
  const originalConfigPathSetting = rclone.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
  const docsImgDir = path.join(__dirname, 'docs', 'images');
  fs.mkdirSync(docsImgDir, { recursive: true });

  const sampleConfPath = path.join(docsImgDir, '_sample_capture.conf');
  const sampleConf = `[sam-english-movies]\ntype = http\nurl = http://172.16.50.7/DHAKA-FLIX-7/English%20Movies/\nno_head = true\n\n[ftpbd-tv-series]\ntype = http\nurl = https://server4.ftpbd.net/FTP-4/English-Foreign-TV-Series/\nno_head = true\n\n[my-google-drive]\ntype = drive\nscope = drive\n`;
  fs.writeFileSync(sampleConfPath, sampleConf, 'utf8');
  rclone.setSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH, sampleConfPath);

  settingsWindow = new BrowserWindow({
    width: 1020,
    height: 720,
    show: true,
    title: "ANTI — ANTI's Not Technically Illegal",
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  settingsWindow.setMenu(null);
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));

  const saveShot = async (filename) => {
    await settingsWindow.webContents.executeJavaScript(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    await new Promise(r => setTimeout(r, 350));
    const img = await settingsWindow.webContents.capturePage();
    fs.writeFileSync(path.join(docsImgDir, filename), img.toPNG());
    console.log('Saved screenshot:', filename);
  };

  settingsWindow.webContents.on('did-finish-load', async () => {
    try {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      await wait(1200);
      await saveShot('dashboard.png');

      await settingsWindow.webContents.executeJavaScript(`document.getElementById('btn-one-click-ftp').click()`);
      await wait(1000);
      await saveShot('one-click-ftp.png');
      await settingsWindow.webContents.executeJavaScript(`document.getElementById('btn-ftp-close').click()`);
      await wait(300);

      await settingsWindow.webContents.executeJavaScript(`document.getElementById('btn-add-remote').click()`);
      await wait(600);
      await settingsWindow.webContents.executeJavaScript(`
        document.getElementById('editor-remote-name').value = 'ftpbd-tv';
        document.getElementById('editor-remote-skip-ssl').checked = true;
        document.getElementById('provider-card-custom').click();
      `);
      await wait(600);
      await saveShot('add-remote.png');
      await settingsWindow.webContents.executeJavaScript(`document.getElementById('btn-editor-cancel').click()`);
      await wait(300);

      await settingsWindow.webContents.executeJavaScript(`document.getElementById('tab-general').click()`);
      await wait(600);
      await saveShot('settings.png');
    } catch (err) {
      console.error('Failed to capture screenshots:', err);
    } finally {
      if (originalConfigPathSetting) {
        rclone.setSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH, originalConfigPathSetting);
      }
      if (fs.existsSync(sampleConfPath)) {
        fs.unlinkSync(sampleConfPath);
      }
      app.exit(0);
    }
  });
}

app.on('window-all-closed', (e) => {
  // Prevent quitting when window is closed, runs purely in Tray
  e.preventDefault();
});

app.on('will-quit', () => {
  if (rclone) {
    rclone.shutdown();
  }
});
