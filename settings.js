const { ipcRenderer, shell } = require('electron');

// Store settings state in memory
let originalSettings = {};
let allProviders = [];
let providersLoadPromise = null;

async function ensureProvidersLoaded() {
  if (!providersLoadPromise) {
    providersLoadPromise = loadProviders();
  }
  await providersLoadPromise;
}

// Helper to recursively convert object keys to camelCase/lowercase
function normalizeKeys(obj) {
  if (Array.isArray(obj)) {
    return obj.map(normalizeKeys);
  } else if (obj !== null && typeof obj === 'object') {
    const newObj = {};
    for (const key of Object.keys(obj)) {
      const lowerKey = key.charAt(0).toLowerCase() + key.slice(1);
      newObj[lowerKey] = normalizeKeys(obj[key]);
    }
    return newObj;
  }
  return obj;
}

// Config Editor State
let currentConfig = {};
let oauthOpenUrl = '';
let activeLogProfile = '';
let lastFtpScanResults = [];
let ftpCategoryFilter = 'all';
let dashboardFilter = 'all';
let mediaBrowserProfile = '';
let mediaBrowserRelPath = '';
let mediaBrowserItems = [];
let mediaBrowserView = 'grid';
let mediaBrowserFolderCover = null;
const READONLY_PROVIDERS = ['http'];

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  loadAllSettings();
  checkWinFspStatus();
  loadRemotes();
  loadVersion();
  providersLoadPromise = loadProviders();
  loadRemotesDashboard();

  // Setup Event Listeners
  document.getElementById('btn-save-settings').addEventListener('click', saveSettings);
  document.getElementById('btn-reset-settings').addEventListener('click', resetToDefaults);
  document.getElementById('btn-install-winfsp').addEventListener('click', installWinFsp);
  document.getElementById('btn-backup-config').addEventListener('click', backupConfig);
  document.getElementById('btn-restore-config').addEventListener('click', restoreConfig);

  // Settings Browse pickers & Explorer Navigation Pane refresh
  const btnBrowseConfig = document.getElementById('btn-browse-config');
  if (btnBrowseConfig) {
    btnBrowseConfig.addEventListener('click', async () => {
      const input = document.getElementById('prefkey001-rconfig-file-path');
      const selected = await ipcRenderer.invoke('browse-file', input.value);
      if (selected) {
        input.value = selected;
        markSettingsDirty();
      }
    });
  }
  const btnBrowseMount = document.getElementById('btn-browse-mount');
  if (btnBrowseMount) {
    btnBrowseMount.addEventListener('click', async () => {
      const input = document.getElementById('prefkey002-base-mount-path');
      const selected = await ipcRenderer.invoke('browse-folder', input.value);
      if (selected) {
        input.value = selected;
        markSettingsDirty();
      }
    });
  }
  const btnSyncNavPane = document.getElementById('btn-sync-nav-pane');
  if (btnSyncNavPane) {
    btnSyncNavPane.addEventListener('click', async () => {
      await saveSettings();
      const res = await ipcRenderer.invoke('sync-explorer-nav-pane');
      if (res && res.success) {
        showToast('Explorer Sidebar Updated', 'ANTI has been synced with Windows File Explorer\'s Navigation Pane.', 'success');
      } else {
        showToast('Sync Failed', (res && res.error) || 'Could not update Explorer Navigation Pane.', 'error');
      }
    });
  }

  // Track unsaved changes inside System Settings
  document.querySelectorAll('#content-general input, #content-general textarea').forEach(el => {
    el.addEventListener('input', markSettingsDirty);
    el.addEventListener('change', markSettingsDirty);
  });

  const alwaysMountToggle = document.getElementById('prefkey017-always-mount');
  if (alwaysMountToggle) {
    alwaysMountToggle.addEventListener('change', () => {
      syncAlwaysMountWarning();
      if (alwaysMountToggle.checked) {
        showToast(
          'Always Mount Enabled',
          'All configured remotes will auto-mount on startup and after sleep/wake. Unreachable drives (wrong network/VPN or offline servers) may slow startup and cause mount errors. Prefer per-remote Auto-Mount for only the drives you need.',
          'warning'
        );
      }
    });
  }

  // Dashboard search, filter pills & batch actions
  const dashSearch = document.getElementById('dashboard-search-input');
  if (dashSearch) {
    dashSearch.addEventListener('input', applyDashboardFilters);
  }
  document.querySelectorAll('#dashboard-filter-pills .filter-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#dashboard-filter-pills .filter-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      dashboardFilter = pill.dataset.filter || 'all';
      applyDashboardFilters();
    });
  });
  const btnOpenRingFolder = document.getElementById('btn-open-ring-folder');
  if (btnOpenRingFolder) {
    btnOpenRingFolder.addEventListener('click', () => {
      ipcRenderer.invoke('open-base-mount-folder');
    });
  }
  const btnDisconnectAll = document.getElementById('btn-disconnect-all');
  if (btnDisconnectAll) {
    btnDisconnectAll.addEventListener('click', async () => {
      btnDisconnectAll.disabled = true;
      await ipcRenderer.invoke('disconnect-all-profiles');
      showToast('Disconnecting All', 'Unmounting and stopping all active remotes...', 'info');
    });
  }
  
  // Enable/disable backup buttons on select change
  document.getElementById('backup-profile-select').addEventListener('change', (e) => {
    const profile = e.target.value;
    const hasProfile = !!profile;
    document.getElementById('btn-backup-config').disabled = !hasProfile;
    document.getElementById('btn-restore-config').disabled = !hasProfile;
  });

  // Manage Remotes event listeners
  document.getElementById('btn-add-remote').addEventListener('click', openAddRemoteModal);
  const btnOneClickFtp = document.getElementById('btn-one-click-ftp');
  if (btnOneClickFtp) {
    btnOneClickFtp.addEventListener('click', openOneClickFtpModal);
  }
  const btnFtpClose = document.getElementById('btn-ftp-close');
  if (btnFtpClose) {
    btnFtpClose.addEventListener('click', () => {
      document.getElementById('one-click-ftp-modal').style.display = 'none';
    });
  }
  const btnFtpRescan = document.getElementById('btn-ftp-rescan');
  if (btnFtpRescan) {
    btnFtpRescan.addEventListener('click', runFtpNetworkScan);
  }
  const btnFtpMountAll = document.getElementById('btn-ftp-mount-all');
  if (btnFtpMountAll) {
    btnFtpMountAll.addEventListener('click', mountAllReadyFtpServers);
  }
  const chkFtpOffline = document.getElementById('ftp-show-offline');
  if (chkFtpOffline) {
    chkFtpOffline.addEventListener('change', renderFtpScanResults);
  }
  const btnFtpProbeCustom = document.getElementById('btn-ftp-probe-custom');
  if (btnFtpProbeCustom) {
    btnFtpProbeCustom.addEventListener('click', probeCustomFtpUrl);
  }
  const inputFtpCustomUrl = document.getElementById('ftp-custom-url-input');
  if (inputFtpCustomUrl) {
    inputFtpCustomUrl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') probeCustomFtpUrl();
    });
  }
  const inputFtpCategorySearch = document.getElementById('ftp-category-search');
  if (inputFtpCategorySearch) {
    inputFtpCategorySearch.addEventListener('input', renderFtpScanResults);
  }
  document.querySelectorAll('#ftp-category-tabs .filter-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#ftp-category-tabs .filter-pill').forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      ftpCategoryFilter = pill.dataset.cat || 'all';
      renderFtpScanResults();
    });
  });
  const btnFtpImport = document.getElementById('btn-ftp-import');
  if (btnFtpImport) {
    btnFtpImport.addEventListener('click', async () => {
      const res = await ipcRenderer.invoke('import-ftp-servers');
      if (res && res.success) {
        showToast('Imported', `Imported ${res.importedCount} FTP server(s). Rescanning...`, 'success');
        await runFtpNetworkScan();
      } else if (res && !res.canceled) {
        showToast('Import Failed', res.error || 'Could not import JSON file.', 'error');
      }
    });
  }
  const btnFtpExport = document.getElementById('btn-ftp-export');
  if (btnFtpExport) {
    btnFtpExport.addEventListener('click', async () => {
      const res = await ipcRenderer.invoke('export-ftp-servers');
      if (res && res.success) {
        showToast('Exported', `Exported ${res.count} server(s) to ${res.path}`, 'success');
      } else if (res && !res.canceled) {
        showToast('Export Failed', res.error || 'Could not export JSON file.', 'error');
      }
    });
  }

  // Live streaming speed poller (runs only when >= 1 drive is mounted)
  setInterval(pollLiveMountStats, 2000);

  // Initialize Steam x Netflix Movies & Games Hubs + Free Disk Space + Ctrl+K Search
  initMediaAndGamesHubs();
  refreshSidebarDiskSpace();

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const activeTab = document.querySelector('.nav-tab.active')?.dataset.tab;
      const targetInput =
        activeTab === 'movies' ? document.getElementById('movies-search-input') :
        activeTab === 'games' ? document.getElementById('games-search-input') :
        document.getElementById('dashboard-search-input');
      if (targetInput) {
        targetInput.focus();
        targetInput.select();
      }
    }
  });
  document.getElementById('btn-editor-cancel').addEventListener('click', () => {
    document.getElementById('config-editor-modal').style.display = 'none';
  });
  document.getElementById('btn-editor-save').addEventListener('click', saveRemote);
  
  // Initialize Visual Provider Grid card click actions and icon injection
  const typeInput = document.getElementById('editor-remote-type');
  const providerCards = document.querySelectorAll('.provider-card');
  providerCards.forEach(card => {
    const type = card.dataset.type;
    const iconContainer = card.querySelector('.provider-card-icon');
    if (iconContainer) {
      iconContainer.innerHTML = getProviderSVG(type);
    }
    
    card.addEventListener('click', () => {
      if (typeInput.disabled) return; // ignore in edit mode
      if (type === 'custom') {
        const customCard = document.getElementById('provider-card-custom');
        if (customCard) customCard.classList.add('active');
        const customContainer = document.getElementById('custom-provider-select-container');
        if (customContainer) customContainer.style.display = 'block';
        providerCards.forEach(c => {
          if (c.dataset.type !== 'custom') c.classList.remove('active');
        });
        const customSelect = document.getElementById('custom-provider-select');
        typeInput.value = customSelect.value;
      } else {
        typeInput.value = type;
      }
      typeInput.dispatchEvent(new Event('input', { bubbles: true }));
      typeInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  // Handle custom provider search filter
  const customSearch = document.getElementById('custom-provider-search');
  if (customSearch) {
    customSearch.addEventListener('input', (e) => {
      populateCustomProviderSelect(e.target.value, document.getElementById('custom-provider-select').value);
    });
  }

  // Handle custom provider select dropdown change
  document.getElementById('custom-provider-select').addEventListener('change', (e) => {
    if (typeInput.disabled) return;
    typeInput.value = e.target.value;
    typeInput.dispatchEvent(new Event('input', { bubbles: true }));
    typeInput.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // Show/hide Always Mount warning in Remote Editor
  const editorAutoMount = document.getElementById('editor-remote-auto-mount');
  if (editorAutoMount) {
    editorAutoMount.addEventListener('change', () => {
      const warn = document.getElementById('editor-always-mount-warning');
      if (warn) warn.style.display = editorAutoMount.checked ? 'block' : 'none';
    });
  }

  // In-app Video Picker / Media Browser modal listeners
  const btnMediaClose = document.getElementById('btn-media-close');
  if (btnMediaClose) {
    btnMediaClose.addEventListener('click', () => {
      document.getElementById('media-browser-modal').style.display = 'none';
    });
  }
  const btnMediaUp = document.getElementById('btn-media-up');
  if (btnMediaUp) {
    btnMediaUp.addEventListener('click', () => {
      if (!mediaBrowserRelPath) return;
      const parts = mediaBrowserRelPath.split('/').filter(Boolean);
      parts.pop();
      loadMediaBrowserDir(parts.join('/'));
    });
  }
  const btnMediaRefresh = document.getElementById('btn-media-refresh');
  if (btnMediaRefresh) {
    btnMediaRefresh.addEventListener('click', () => loadMediaBrowserDir(mediaBrowserRelPath));
  }
  const btnMediaOpenExplorer = document.getElementById('btn-media-open-explorer');
  if (btnMediaOpenExplorer) {
    btnMediaOpenExplorer.addEventListener('click', () => {
      if (mediaBrowserProfile) ipcRenderer.invoke('open-folder', mediaBrowserProfile);
    });
  }
  const inputMediaSearch = document.getElementById('media-browser-search');
  if (inputMediaSearch) {
    inputMediaSearch.addEventListener('input', renderMediaBrowserList);
  }
  const btnMediaViewToggle = document.getElementById('btn-media-view-toggle');
  if (btnMediaViewToggle) {
    btnMediaViewToggle.addEventListener('click', () => {
      mediaBrowserView = mediaBrowserView === 'grid' ? 'list' : 'grid';
      btnMediaViewToggle.innerText = mediaBrowserView === 'grid' ? '☰ List' : '▦ Grid';
      const listEl = document.getElementById('media-browser-list');
      if (listEl) listEl.classList.toggle('grid-view', mediaBrowserView === 'grid');
      renderMediaBrowserList();
    });
  }
  const btnMediaDownloadFolder = document.getElementById('btn-media-download-folder');
  if (btnMediaDownloadFolder) {
    btnMediaDownloadFolder.addEventListener('click', () => {
      triggerDownloadToPc(mediaBrowserProfile, mediaBrowserRelPath, mediaBrowserRelPath || mediaBrowserProfile);
    });
  }

  ipcRenderer.on('download-progress', (event, { line }) => {
    const bar = document.getElementById('media-download-progress');
    const txt = document.getElementById('media-download-progress-text');
    if (bar && txt && line) {
      bar.style.display = 'block';
      txt.innerText = `⬇ ${line}`;
    }
  });

  // In-app Log Viewer modal listeners
  document.getElementById('btn-logs-close').addEventListener('click', () => {
    document.getElementById('log-viewer-modal').style.display = 'none';
  });
  document.getElementById('btn-logs-refresh').addEventListener('click', async () => {
    if (activeLogProfile) {
      const logs = await ipcRenderer.invoke('get-profile-logs', activeLogProfile);
      document.getElementById('log-viewer-content').textContent = logs;
    }
  });
  document.getElementById('btn-logs-copy').addEventListener('click', async () => {
    const text = document.getElementById('log-viewer-content').textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      showToast('Copied', 'Event logs copied to clipboard.', 'success');
    } catch (e) {
      showToast('Copy Failed', 'Could not copy logs to clipboard.', 'error');
    }
  });
  document.getElementById('btn-logs-clear').addEventListener('click', async () => {
    if (activeLogProfile) {
      await ipcRenderer.invoke('clear-profile-logs', activeLogProfile);
      document.getElementById('log-viewer-content').textContent = 'No logs recorded yet.';
      showToast('Cleared', `Cleared logs for "${activeLogProfile}".`, 'info');
    }
  });

  // Close modals with Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const mediaModal = document.getElementById('media-browser-modal');
      if (mediaModal && mediaModal.style.display !== 'none') {
        mediaModal.style.display = 'none';
        return;
      }
      const ftpModal = document.getElementById('one-click-ftp-modal');
      if (ftpModal && ftpModal.style.display !== 'none') {
        ftpModal.style.display = 'none';
        return;
      }
      const logModal = document.getElementById('log-viewer-modal');
      if (logModal && logModal.style.display !== 'none') {
        logModal.style.display = 'none';
        return;
      }
      const editorModal = document.getElementById('config-editor-modal');
      const oauthOverlay = document.getElementById('oauth-waiting-overlay');
      if (editorModal && editorModal.style.display !== 'none' && (!oauthOverlay || oauthOverlay.style.display === 'none')) {
        editorModal.style.display = 'none';
      }
    }
  });

  typeInput.addEventListener('input', async (e) => {
    const providerName = e.target.value.trim().toLowerCase();
    await ensureProvidersLoaded();
    const provider = allProviders.find(p => p.name === providerName);
    syncProviderCards(providerName);
    if (provider) {
      renderRemoteForm(providerName);
      document.getElementById('btn-editor-save').disabled = false;
    } else {
      document.getElementById('dynamic-form-fields').innerHTML = '';
      document.getElementById('btn-editor-save').disabled = true;
    }
  });

  typeInput.addEventListener('change', (e) => {
    const providerName = e.target.value.trim().toLowerCase();
    syncProviderCards(providerName);
  });

  document.getElementById('btn-overlay-open-browser').addEventListener('click', () => {
    if (oauthOpenUrl) {
      shell.openExternal(oauthOpenUrl);
    }
  });

  document.getElementById('btn-overlay-cancel').addEventListener('click', async () => {
    try {
      await ipcRenderer.invoke('cancel-oauth-authorize');
    } catch (e) {
      console.error('Failed to cancel authorization:', e);
    }
    document.getElementById('oauth-waiting-overlay').style.display = 'none';
  });
});

// Tab navigation handler
function initTabs() {
  const tabs = document.querySelectorAll('.nav-tab');
  const contents = document.querySelectorAll('.tab-content');
  const footer = document.getElementById('settings-footer');

  tabs.forEach(tab => {
    tab.addEventListener('click', async () => {
      // Remove active classes
      tabs.forEach(t => t.classList.remove('active'));
      contents.forEach(c => c.classList.remove('active'));

      // Add active classes
      tab.classList.add('active');
      const targetContent = document.getElementById(`content-${tab.dataset.tab}`);
      if (targetContent) {
        targetContent.classList.add('active');
      }

      // Show Save/Reset footer ONLY on Settings tab
      if (footer) {
        footer.style.display = tab.dataset.tab === 'general' ? 'flex' : 'none';
      }

      if (tab.dataset.tab === 'remotes') {
        await loadRemotesDashboard();
      } else if (tab.dataset.tab === 'movies') {
        await ensureHubLoaded('movies');
      } else if (tab.dataset.tab === 'games') {
        await ensureHubLoaded('games');
      }
    });
  });
}

function markSettingsDirty() {
  const badge = document.getElementById('unsaved-settings-badge');
  if (badge) badge.style.display = 'inline-block';
}

function syncAlwaysMountWarning() {
  const warn = document.getElementById('always-mount-warning');
  if (warn) {
    // Always show this warning so users understand the risk before enabling.
    warn.style.display = 'block';
  }
}

function applyDashboardFilters() {
  const query = (document.getElementById('dashboard-search-input')?.value || '').trim().toLowerCase();
  const cards = document.querySelectorAll('.remote-card');
  cards.forEach(card => {
    const name = (card.querySelector('.remote-card-name')?.innerText || '').toLowerCase();
    const type = (card.querySelector('.remote-badge')?.innerText || '').toLowerCase();
    const badge = card.querySelector('.status-badge');
    const isMounted = badge && (badge.classList.contains('mounted') || badge.classList.contains('watching'));

    const matchesQuery = !query || name.includes(query) || type.includes(query);
    let matchesFilter = true;
    if (dashboardFilter === 'mounted') matchesFilter = !!isMounted;
    else if (dashboardFilter === 'disconnected') matchesFilter = !isMounted;

    card.style.display = (matchesQuery && matchesFilter) ? 'flex' : 'none';
  });
}

// Load Rclone version
async function loadVersion() {
  const ver = await ipcRenderer.invoke('get-version');
  document.getElementById('rclone-version-badge').innerText = `Rclone: ${ver}`;
}

// Load settings from main process
async function loadAllSettings() {
  originalSettings = await ipcRenderer.invoke('get-all-settings');
  
  // Populate UI inputs
  for (const [key, value] of Object.entries(originalSettings)) {
    const input = document.getElementById(key);
    if (!input) continue;

    if (input.type === 'checkbox') {
      input.checked = value;
    } else {
      input.value = value;
    }
  }

  syncAlwaysMountWarning();
}

// Save settings to main process
async function saveSettings() {
  const inputs = document.querySelectorAll('#content-general input, #content-general textarea');
  let savedCount = 0;

  for (const input of inputs) {
    const key = input.id;
    if (!key) continue;

    let val = input.value;
    if (input.type === 'checkbox') {
      val = input.checked;
    } else if (input.type === 'number') {
      val = parseInt(input.value, 10);
    }

    // Save only changed settings
    if (originalSettings[key] !== val) {
      await ipcRenderer.invoke('set-setting', { key, val });
      originalSettings[key] = val;
      savedCount++;
    }
  }

  // Visual success indicator
  const unsavedBadge = document.getElementById('unsaved-settings-badge');
  if (unsavedBadge) unsavedBadge.style.display = 'none';
  const btnSave = document.getElementById('btn-save-settings');
  const origText = btnSave.innerText;
  btnSave.innerText = 'Saved!';
  btnSave.style.backgroundColor = 'var(--success-color)';
  
  setTimeout(() => {
    btnSave.innerText = origText;
    btnSave.style.backgroundColor = '';
  }, 2000);
}

// Reset defaults
async function resetToDefaults() {
  const defaults = {
    'prefkey001-rconfig-file-path': '', // will be set to system default in main
    'prefkey0011-rconfig-password': '',
    'prefkey002-base-mount-path': '',
    'prefkey003-ignore-patterns': '\\.remmina\\.,~lock,\\.tmp,\\.log,\\.Trash-1000,\\.lock',
    'prefkey0051-check-interval': 3,
    'prefkey0052-run-at-startup': false,
    'prefkey017-always-mount': false,
    'prefkey006-autosync': true,
    'prefkey013-debug-mode': false,
    'prefkey0061-list-remotes': 'rclone listremotes',
    'prefkey010-rclone-mount': 'rclone mount %profile: %source --volname %profile --vfs-cache-mode writes --network-mode',
    'prefkey011-rclone-sync': 'rclone sync %profile: %source --create-empty-src-dirs',
    'prefkey007-rclone-copy': 'rclone copyto %source %profile:%destination',
    'prefkey008-rclone-purge': 'rclone purge %profile:%destination --ignore-errors',
    'prefkey009-rclone-delete': 'rclone deletefile %profile:%destination',
    'prefkey0111-rclone-check': 'rclone check --size-only --one-way %profile: %destination',
    'prefkey0112-rclone-copyto': 'rclone copyto %profile:%source %destination',
    'prefkey0113-rclone-config': 'rclone config',
    'prefkey0115-rclone-reconnect': 'rclone config reconnect %profile:',
    'prefkey0114-rclone-delete': 'rclone config delete %profile'
  };

  if (confirm('Are you sure you want to reset all settings to default values?')) {
    for (const [key, val] of Object.entries(defaults)) {
      await ipcRenderer.invoke('set-setting', { key, val });
      const input = document.getElementById(key);
      if (input) {
        if (input.type === 'checkbox') {
          input.checked = val;
        } else {
          input.value = val;
        }
      }
    }
    syncAlwaysMountWarning();
    alert('Settings reset successfully!');
  }
}

// Check WinFsp status and update UI cards
async function checkWinFspStatus() {
  const isInstalled = await ipcRenderer.invoke('is-winfsp-installed');
  
  const indicator = document.getElementById('winfsp-status-indicator');
  const title = document.getElementById('winfsp-status-title');
  const desc = document.getElementById('winfsp-status-desc');
  const installCard = document.getElementById('winfsp-install-card');
  const readyCard = document.getElementById('winfsp-ready-card');
  const statDriver = document.getElementById('stat-driver-status');

  if (isInstalled) {
    indicator.className = 'status-indicator ready';
    title.innerText = 'WinFsp is Ready';
    desc.innerText = 'Support for virtual mounts is active.';
    installCard.style.display = 'none';
    readyCard.style.display = 'block';
    if (statDriver) {
      statDriver.innerText = 'Ready';
      statDriver.style.color = 'var(--success-color)';
    }
  } else {
    indicator.className = 'status-indicator missing';
    title.innerText = 'WinFsp is Missing';
    desc.innerText = 'Drives cannot be mounted without WinFsp.';
    installCard.style.display = 'block';
    readyCard.style.display = 'none';
    if (statDriver) {
      statDriver.innerText = 'Missing';
      statDriver.style.color = 'var(--danger-color)';
    }
  }
}

// Trigger WinFsp installation
async function installWinFsp() {
  await ipcRenderer.invoke('install-winfsp');
  alert('Launching the WinFsp installer. Please complete the installation steps. Once done, reload this tab.');
  
  // Poll to check if installed
  const checkTimer = setInterval(async () => {
    const isInstalled = await ipcRenderer.invoke('is-winfsp-installed');
    if (isInstalled) {
      checkWinFspStatus();
      clearInterval(checkTimer);
    }
  }, 3000);
}

// Load Rclone remotes dropdown for Backup page
async function loadRemotes() {
  const remotes = await ipcRenderer.invoke('list-remotes');
  const select = document.getElementById('backup-profile-select');
  
  // Clear previous options
  select.innerHTML = '<option value="">-- Select a Profile --</option>';

  if (remotes.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.innerText = 'No remotes found.';
    select.appendChild(opt);
    return;
  }

  remotes.forEach(profile => {
    const opt = document.createElement('option');
    opt.value = profile;
    opt.innerText = profile;
    select.appendChild(opt);
  });
}

// Trigger configuration backup
async function backupConfig() {
  const profile = document.getElementById('backup-profile-select').value;
  if (!profile) return;

  const btn = document.getElementById('btn-backup-config');
  btn.disabled = true;
  btn.innerText = 'Backing up...';

  const res = await ipcRenderer.invoke('backup-profile', profile);
  btn.disabled = false;
  btn.innerText = 'Backup rclone.conf';

  if (res.success) {
    alert(`Configuration successfully backed up to local folder for: ${profile}. Rclone watch/sync will upload it.`);
  } else {
    alert(`Backup failed: ${res.error}`);
  }
}

// Trigger configuration restore
async function restoreConfig() {
  const profile = document.getElementById('backup-profile-select').value;
  if (!profile) return;

  if (confirm(`Warning: This will overwrite your current local rclone.conf with the file from remote "${profile}". Are you sure you want to continue?`)) {
    const btn = document.getElementById('btn-restore-config');
    btn.disabled = true;
    btn.innerText = 'Restoring...';

    const res = await ipcRenderer.invoke('restore-profile', profile);
    btn.disabled = false;
    btn.innerText = 'Restore rclone.conf';

    if (res.success) {
      alert('Configuration restored successfully! Rclone configs updated.');
      loadRemotes(); // reload dropdown
    } else {
      alert(`Restore failed. Make sure a .rclone.conf exists on remote "${profile}": ${res.error}`);
    }
  }
}

// Listen to external configuration changes
ipcRenderer.on('config-changed', () => {
  loadRemotes();
  loadRemotesDashboard();
});

// Register the IPC status update listener to process real-time status updates
ipcRenderer.on('profile-status-changed', (event, { profile, status, message }) => {
  const card = document.getElementById(`remote-card-${profile}`);
  if (card) {
    updateRemoteCardStatus(profile, card, status);
    updateDashboardStats();
    if (status === 'ERROR') {
      showToast(`${profile} Error`, message || 'An error occurred.', 'error');
    } else if (message) {
      showToast(`${profile}`, message, 'success');
    }
  }
});


// Load storage providers for dropdown
async function loadProviders() {
  try {
    const rawProviders = await ipcRenderer.invoke('get-providers');
    allProviders = normalizeKeys(rawProviders);
    allProviders.sort((a, b) => a.name.localeCompare(b.name));

    // Populate custom provider select dropdown
    populateCustomProviderSelect('');
  } catch (err) {
    console.error('Failed to load providers:', err);
  }
}

// Populate and filter the custom provider dropdown
function populateCustomProviderSelect(filterText = '', preserveValue = '') {
  const customSelect = document.getElementById('custom-provider-select');
  if (!customSelect) return;

  const q = (filterText || '').trim().toLowerCase();
  const filtered = q
    ? allProviders.filter(p =>
        p.name.toLowerCase().includes(q) ||
        (p.description && p.description.toLowerCase().includes(q))
      )
    : allProviders;

  customSelect.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.innerText = q
    ? `-- ${filtered.length} matching provider(s) --`
    : '-- Choose a provider type (e.g. http, smb, local) --';
  customSelect.appendChild(placeholder);

  filtered.forEach(provider => {
    const opt = document.createElement('option');
    opt.value = provider.name;
    opt.innerText = `${provider.name} (${provider.description})`;
    if (preserveValue && provider.name === preserveValue.toLowerCase()) {
      opt.selected = true;
    }
    customSelect.appendChild(opt);
  });
}

// Open in-app Log Viewer modal
async function openLogViewerModal(profile) {
  activeLogProfile = profile;
  document.getElementById('log-viewer-title').innerText = `Event Logs: ${profile}`;
  document.getElementById('log-viewer-subtitle').innerText = 'Live diagnostics and rclone output';
  const logs = await ipcRenderer.invoke('get-profile-logs', profile);
  const pre = document.getElementById('log-viewer-content');
  pre.textContent = logs;
  document.getElementById('log-viewer-modal').style.display = 'flex';
  pre.scrollTop = pre.scrollHeight;
}

// --- One-Click FTP Discovery & Auto-Mount ---
async function openOneClickFtpModal() {
  document.getElementById('one-click-ftp-modal').style.display = 'flex';
  await runFtpNetworkScan();
}

async function runFtpNetworkScan() {
  const resultsEl = document.getElementById('ftp-scan-results');
  const summaryEl = document.getElementById('ftp-scan-summary');
  const rescanBtn = document.getElementById('btn-ftp-rescan');
  const mountAllBtn = document.getElementById('btn-ftp-mount-all');

  if (rescanBtn) {
    rescanBtn.disabled = true;
    rescanBtn.innerText = 'Scanning...';
  }
  if (mountAllBtn) mountAllBtn.disabled = true;
  if (summaryEl) summaryEl.innerText = 'Probing Sam Online, Circle FTP, FTPBD & BDIX servers...';
  if (resultsEl) {
    resultsEl.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>Scanning your ISP network (takes ~3 seconds)...</span></div>';
  }

  try {
    lastFtpScanResults = await ipcRenderer.invoke('scan-ftp-servers');
    renderFtpScanResults();
  } catch (err) {
    if (summaryEl) summaryEl.innerText = 'Scan failed.';
    if (resultsEl) {
      resultsEl.innerHTML = `<div class="empty-state">Error scanning servers: ${err.message}</div>`;
    }
  } finally {
    if (rescanBtn) {
      rescanBtn.disabled = false;
      rescanBtn.innerText = 'Rescan';
    }
  }
}

async function probeCustomFtpUrl() {
  const input = document.getElementById('ftp-custom-url-input');
  const btn = document.getElementById('btn-ftp-probe-custom');
  let rawUrl = (input ? input.value : '').trim();
  if (!rawUrl) {
    showToast('Enter URL', 'Paste an HTTP/HTTPS FTP server URL to probe.', 'warning');
    return;
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    rawUrl = 'http://' + rawUrl;
  }

  btn.disabled = true;
  btn.innerText = 'Probing...';
  try {
    const res = await ipcRenderer.invoke('probe-custom-ftp', rawUrl);
    // Replace or prepend custom entry
    lastFtpScanResults = lastFtpScanResults.filter(item => item.url !== res.url);
    lastFtpScanResults.unshift(res);
    renderFtpScanResults();
    if (res.online) {
      showToast('Server Reachable', `${res.url} responded in ${res.latencyMs}ms!`, 'success');
    } else {
      showToast('Server Unreachable', `${res.url} did not respond (${res.error || 'offline'}).`, 'error');
    }
  } catch (err) {
    showToast('Probe Error', err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.innerText = 'Probe URL';
  }
}

function renderFtpScanResults() {
  const resultsEl = document.getElementById('ftp-scan-results');
  const summaryEl = document.getElementById('ftp-scan-summary');
  const mountAllBtn = document.getElementById('btn-ftp-mount-all');
  const showOffline = document.getElementById('ftp-show-offline')?.checked || false;

  const onlineServers = lastFtpScanResults.filter(s => s.online);
  const readyServers = onlineServers.filter(s => s.mountable && !s.authRequired);

  if (summaryEl) {
    if (onlineServers.length > 0) {
      summaryEl.innerText = `Found ${onlineServers.length} reachable category/node(s) (${readyServers.length} ready to mount).`;
    } else {
      summaryEl.innerText = `No built-in BDIX servers responded (turn off VPN or paste your ISP's FTP URL above).`;
    }
  }

  if (mountAllBtn) {
    mountAllBtn.disabled = readyServers.length === 0;
    mountAllBtn.innerText = readyServers.length > 0 ? `Mount All Ready (${readyServers.length})` : 'Mount All Ready';
  }

  const inferServerCategory = (s) => {
    if (s.category) return s.category;
    const text = `${s.name || ''} ${s.url || ''}`.toLowerCase();
    if (text.includes('game') || text.includes('pc%20games') || text.includes('console') || text.includes('android')) return 'games';
    if (text.includes('series') || text.includes('anime') || text.includes('cartoon') || text.includes('wwe') || text.includes('documentary') || text.includes('show')) return 'series';
    if (text.includes('software') || text.includes('tutorial') || text.includes('doc')) return 'software';
    return 'movies';
  };

  const visibleBase = showOffline ? lastFtpScanResults : onlineServers;
  const catQuery = (document.getElementById('ftp-category-search')?.value || '').trim().toLowerCase();
  const visible = visibleBase.filter(s => {
    const matchesTab = ftpCategoryFilter === 'all' || inferServerCategory(s) === ftpCategoryFilter;
    const matchesSearch = !catQuery ||
      (s.name || '').toLowerCase().includes(catQuery) ||
      (s.group || '').toLowerCase().includes(catQuery) ||
      (s.url || '').toLowerCase().includes(catQuery);
    return matchesTab && matchesSearch;
  });
  resultsEl.innerHTML = '';

  if (visible.length === 0) {
    resultsEl.innerHTML = `
      <div class="empty-state">
        <h3>No Reachable Servers Found</h3>
        <p>BDIX servers like Sam Online, Circle FTP, and FTPBD depend on your ISP's peering. Make sure any VPN is turned off, or paste your ISP's FTP link in the box above and click <strong>Probe URL</strong>.</p>
      </div>
    `;
    return;
  }

  // Group results by provider
  const groupMap = new Map();
  visible.forEach((server) => {
    const grp = server.group || 'Other';
    if (!groupMap.has(grp)) groupMap.set(grp, []);
    groupMap.get(grp).push(server);
  });

  // Sort groups so groups with online servers come first
  const sortedGroups = Array.from(groupMap.entries()).sort((a, b) => {
    const aOnline = a[1].filter(x => x.online).length;
    const bOnline = b[1].filter(x => x.online).length;
    if ((aOnline > 0) !== (bOnline > 0)) return aOnline > 0 ? -1 : 1;
    return 0;
  });

  sortedGroups.forEach(([groupName, servers]) => {
    const groupCard = document.createElement('div');
    groupCard.className = 'ftp-provider-group';

    const groupOnline = servers.filter(s => s.online);
    const groupReady = groupOnline.filter(s => s.mountable);
    const bestPing = groupOnline.length > 0
      ? Math.min(...groupOnline.map(s => s.latencyMs || 999))
      : null;

    // Provider Group Header
    const header = document.createElement('div');
    header.className = 'ftp-provider-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ftp-provider-title-wrap';

    const titleEl = document.createElement('span');
    titleEl.className = 'ftp-provider-title';
    titleEl.innerText = groupName;
    titleWrap.appendChild(titleEl);

    if (groupOnline.length > 0) {
      const statTag = document.createElement('span');
      statTag.className = 'ftp-tag online';
      statTag.innerText = `${groupOnline.length} Online${bestPing !== null ? ` • ${bestPing}ms` : ''}`;
      titleWrap.appendChild(statTag);
    } else {
      const offTag = document.createElement('span');
      offTag.className = 'ftp-tag offline';
      offTag.innerText = 'Offline on this ISP';
      titleWrap.appendChild(offTag);
    }

    header.appendChild(titleWrap);

    if (groupReady.length > 1) {
      const btnGroupMount = document.createElement('button');
      btnGroupMount.className = 'btn btn-secondary btn-success-hover';
      btnGroupMount.style.padding = '5px 12px';
      btnGroupMount.style.fontSize = '0.78rem';
      btnGroupMount.innerText = `Mount All ${groupName.split(' ')[0]} (${groupReady.length})`;
      btnGroupMount.addEventListener('click', async () => {
        btnGroupMount.disabled = true;
        btnGroupMount.innerText = `Mounting ${groupReady.length}...`;
        for (const srv of groupReady) {
          await oneClickAddAndMount(srv);
        }
        btnGroupMount.innerText = 'All Mounted ✓';
      });
      header.appendChild(btnGroupMount);
    }

    groupCard.appendChild(header);

    // 2-Column Category Grid
    const grid = document.createElement('div');
    grid.className = 'ftp-category-grid';

    servers.forEach((server) => {
      const item = document.createElement('div');
      item.className = `ftp-server-item ${server.online ? 'online' : 'offline'}`;

      const top = document.createElement('div');
      top.className = 'ftp-server-top';

      const info = document.createElement('div');
      info.className = 'ftp-server-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'ftp-server-name';
      nameEl.innerText = server.name;
      nameEl.title = `${server.name} — ${server.url}`;

      const metaRow = document.createElement('div');
      metaRow.className = 'ftp-server-meta';

      if (server.online) {
        const pingTag = document.createElement('span');
        pingTag.className = 'ftp-tag online';
        const kind = server.isDirIndex ? 'Dir' : (server.mountable ? 'OK' : 'Portal');
        pingTag.innerText = `${kind} • ${server.latencyMs || 0}ms`;
        pingTag.title = server.isDirIndex ? 'Directory listing detected' : (server.mountable ? 'Reachable HTTP endpoint' : 'Reachable but not a plain directory listing');
        metaRow.appendChild(pingTag);

        if (!server.mountable) {
          const portalTag = document.createElement('span');
          portalTag.className = 'ftp-tag portal';
          portalTag.innerText = server.authRequired ? 'Auth Required' : 'Portal / Non-index';
          portalTag.title = server.authRequired
            ? 'Server is reachable but requires login credentials.'
            : 'Reachable, but not a plain directory listing. You can still try mounting it.';
          metaRow.appendChild(portalTag);
        }

        if (server.skipSsl) {
          const sslTag = document.createElement('span');
          sslTag.className = 'ftp-tag ssl';
          sslTag.innerText = 'SSL Bypass';
          metaRow.appendChild(sslTag);
        }
      } else {
        const offTag = document.createElement('span');
        offTag.className = 'ftp-tag offline';
        const parts = [];
        if (server.error) parts.push(server.error);
        if (server.statusCode) parts.push(`HTTP ${server.statusCode}`);
        offTag.innerText = parts.join(' • ') || 'Unreachable';
        offTag.title = offTag.innerText;
        metaRow.appendChild(offTag);
      }

      const urlEl = document.createElement('div');
      urlEl.className = 'ftp-server-url';
      urlEl.innerText = server.url;
      urlEl.title = server.url;

      info.appendChild(nameEl);
      info.appendChild(metaRow);
      info.appendChild(urlEl);
      top.appendChild(info);

      const actions = document.createElement('div');
      actions.className = 'ftp-server-actions';

      const subLinks = Array.isArray(server.subLinks) ? server.subLinks : [];
      let subDrawer = null;

      if (server.online) {
        if (server.group === 'Custom' && !server.isCustom) {
          const btnSaveCustom = document.createElement('button');
          btnSaveCustom.className = 'btn btn-secondary';
          btnSaveCustom.innerText = 'Save';
          btnSaveCustom.title = 'Save this server permanently to your One-Click FTP list';
          btnSaveCustom.addEventListener('click', async () => {
            await ipcRenderer.invoke('save-custom-ftp-server', {
              id: server.id,
              name: server.name,
              group: 'My Saved Servers',
              url: server.url
            });
            server.isCustom = true;
            server.group = 'My Saved Servers';
            showToast('Server Saved', `${server.name} saved to your One-Click FTP list.`, 'success');
            renderFtpScanResults();
          });
          actions.appendChild(btnSaveCustom);
        }

        if (server.isCustom) {
          const btnRemoveCustom = document.createElement('button');
          btnRemoveCustom.className = 'btn btn-secondary btn-danger-subtle';
          btnRemoveCustom.innerText = '×';
          btnRemoveCustom.title = 'Remove from My Saved Servers';
          btnRemoveCustom.addEventListener('click', async () => {
            await ipcRenderer.invoke('delete-custom-ftp-server', server.url);
            lastFtpScanResults = lastFtpScanResults.filter(s => s.url !== server.url);
            showToast('Removed', `Removed ${server.name} from saved servers.`, 'info');
            renderFtpScanResults();
          });
          actions.appendChild(btnRemoveCustom);
        }

        if (subLinks.length > 0) {
          const btnFolders = document.createElement('button');
          btnFolders.className = 'btn btn-secondary';
          btnFolders.innerText = `Folders (${subLinks.length})`;
          btnFolders.title = 'Pick individual subfolders discovered on this server';
          btnFolders.addEventListener('click', () => {
            if (subDrawer) subDrawer.classList.toggle('open');
          });
          actions.appendChild(btnFolders);
        }

        const existingCard = document.getElementById(`remote-card-${server.id}`);
        const isCurrentlyMounted = !!(existingCard && existingCard.querySelector('.status-badge.mounted'));
        if (isCurrentlyMounted) {
          const btnOpen = document.createElement('button');
          btnOpen.className = 'btn btn-secondary';
          btnOpen.innerText = 'Open';
          btnOpen.addEventListener('click', () => ipcRenderer.invoke('open-folder', server.id));
          actions.appendChild(btnOpen);
        }

        const btnMount = document.createElement('button');
        btnMount.className = 'btn btn-primary btn-success-hover';
        btnMount.innerText = isCurrentlyMounted ? 'Mounted ✓' : 'Mount';
        btnMount.disabled = isCurrentlyMounted;
        btnMount.title = isCurrentlyMounted ? 'Already mounted' : 'Add & Mount in one click';
        btnMount.addEventListener('click', () => oneClickAddAndMount(server, btnMount));
        actions.appendChild(btnMount);
      }

      top.appendChild(actions);
      item.appendChild(top);

      // Expandable discovered subfolder chips (for FTPBD roots, Circle FTP, or custom probed URLs)
      if (server.online && subLinks.length > 0) {
        subDrawer = document.createElement('div');
        subDrawer.className = 'ftp-sublinks-drawer';
        subLinks.forEach((sub) => {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'ftp-sublink-chip';
          chip.innerText = `+ ${sub.name}`;
          chip.title = `One-click mount ${sub.url}`;
          chip.addEventListener('click', () => {
            oneClickAddAndMount(
              {
                id: sub.id,
                name: `${server.name}: ${sub.name}`,
                url: sub.url,
                skipSsl: !!server.skipSsl
              },
              chip
            );
          });
          subDrawer.appendChild(chip);
        });
        item.appendChild(subDrawer);
      }

      grid.appendChild(item);
    });

    groupCard.appendChild(grid);
    resultsEl.appendChild(groupCard);
  });
}

async function oneClickAddAndMount(server, triggerBtn = null) {
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerText = 'Mounting...';
  }
  try {
    const safeId = (server.id || 'ftp-server').replace(/[^a-zA-Z0-9_\-]/g, '-');
    currentConfig[safeId] = {
      type: 'http',
      url: server.finalUrl || server.url,
      no_head: 'true'
    };
    const newContent = stringifyINI(currentConfig);
    const writeRes = await ipcRenderer.invoke('write-config-file', newContent);
    if (!writeRes.success) {
      throw new Error(writeRes.error || 'Failed to save remote config');
    }

    // Persist SSL bypass automatically if detected during probe
    const optionsRegistryStr = originalSettings['hiddenkey013-profile-options'] || '{}';
    let optionsRegistry = {};
    try {
      optionsRegistry = JSON.parse(optionsRegistryStr);
    } catch (e) {}
    if (server.skipSsl) {
      optionsRegistry[safeId] = { skipSsl: true };
    } else {
      delete optionsRegistry[safeId];
    }
    await ipcRenderer.invoke('set-setting', { key: 'hiddenkey013-profile-options', val: JSON.stringify(optionsRegistry) });
    originalSettings['hiddenkey013-profile-options'] = JSON.stringify(optionsRegistry);

    await loadRemotesDashboard();
    await loadRemotes();

    await ipcRenderer.invoke('mount-profile', safeId);
    showToast('One-Click FTP', `${server.name} added and mounting!`, 'success');
    if (triggerBtn) {
      triggerBtn.innerText = 'Mounted ✓';
    }
  } catch (err) {
    showToast('One-Click FTP Failed', err.message, 'error');
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerText = 'Add & Mount';
    }
  }
}

async function mountAllReadyFtpServers() {
  const ready = lastFtpScanResults.filter(s => s.online && s.mountable);
  if (ready.length === 0) return;

  const btn = document.getElementById('btn-ftp-mount-all');
  if (btn) {
    btn.disabled = true;
    btn.innerText = `Mounting ${ready.length}...`;
  }
  for (const server of ready) {
    await oneClickAddAndMount(server);
  }
  if (btn) {
    btn.innerText = 'All Mounted ✓';
  }
}

// Friendly provider name mappings
const PROVIDER_LABELS = {
  'drive': 'Google Drive',
  'dropbox': 'Dropbox',
  'onedrive': 'OneDrive',
  'sftp': 'SFTP Server',
  's3': 'Amazon S3',
  'b2': 'Backblaze B2',
  'mega': 'MEGA',
  'ftp': 'FTP Server',
  'webdav': 'WebDAV',
  'alias': 'Alias',
  'crypt': 'Encrypted Remote'
};

function getFriendlyProviderName(type) {
  const t = type.toLowerCase().trim();
  return PROVIDER_LABELS[t] || (t.charAt(0).toUpperCase() + t.slice(1));
}

const lastActivities = {};

// Slide-in toast notification system
function showToast(title, message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  
  const header = document.createElement('div');
  header.className = 'toast-header';
  header.innerText = title;
  
  const body = document.createElement('div');
  body.className = 'toast-body';
  body.innerText = message;
  
  toast.appendChild(header);
  toast.appendChild(body);
  container.appendChild(toast);
  
  setTimeout(() => toast.classList.add('show'), 10);
  
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, 5000);
}

// Override browser alert with severity-aware toasts
window.alert = function(msg) {
  const lower = String(msg || '').toLowerCase();
  let type = 'info';
  let title = 'Notification';
  if (lower.includes('error') || lower.includes('failed')) {
    type = 'error';
    title = 'Error';
  } else if (lower.includes('please') || lower.includes('required') || lower.includes('already exists') || lower.includes('can only contain')) {
    type = 'warning';
    title = 'Check Input';
  } else if (lower.includes('success')) {
    type = 'success';
    title = 'Success';
  }
  showToast(title, msg, type);
};

// Dynamically updates status badge, path labels, timestamps, and action buttons in a remote card
function updateRemoteCardStatus(profile, card, status) {
  let badgeClass = 'idle';
  let badgeText = 'disconnected';
  
  if (status === 'MOUNTED') {
    badgeClass = 'mounted';
    badgeText = 'mounted';
    lastActivities[profile] = { state: 'MOUNTED', time: new Date().toLocaleTimeString() };
  } else if (status === 'MOUNTING') {
    badgeClass = 'busy';
    badgeText = 'mounting...';
    lastActivities[profile] = { state: 'MOUNTING', time: new Date().toLocaleTimeString() };
  } else if (status === 'UNMOUNTING') {
    badgeClass = 'busy';
    badgeText = 'disconnecting...';
    lastActivities[profile] = { state: 'UNMOUNTING', time: new Date().toLocaleTimeString() };
  } else if (status === 'WATCHED') {
    badgeClass = 'watching';
    badgeText = 'watching';
    lastActivities[profile] = { state: 'WATCHED', time: new Date().toLocaleTimeString() };
  } else if (status === 'SYNCING' || status === 'BUSSY') {
    badgeClass = 'busy';
    badgeText = 'syncing...';
    lastActivities[profile] = { state: 'SYNCING', time: new Date().toLocaleTimeString() };
  } else if (status === 'ERROR') {
    badgeClass = 'error';
    badgeText = 'error';
    lastActivities[profile] = { state: 'ERROR', time: new Date().toLocaleTimeString() };
  } else {
    badgeClass = 'idle';
    badgeText = 'disconnected';
    if (lastActivities[profile] && lastActivities[profile].state !== 'DISCONNECTED') {
      lastActivities[profile] = { state: 'DISCONNECTED', time: new Date().toLocaleTimeString() };
    }
  }
  
  // Find or create status badge element
  let statusBadge = card.querySelector('.status-badge');
  if (!statusBadge) {
    statusBadge = document.createElement('span');
    statusBadge.className = 'status-badge';
    const typeRow = card.querySelector('.remote-card-type-row');
    if (typeRow) typeRow.appendChild(statusBadge);
  }
  statusBadge.className = `status-badge ${badgeClass}`;
  statusBadge.innerText = badgeText;
  
  // Find or create live streaming speed badge
  let speedBadge = card.querySelector('.stream-speed-badge');
  if (!speedBadge) {
    speedBadge = document.createElement('span');
    speedBadge.className = 'stream-speed-badge';
    speedBadge.id = `speed-badge-${profile}`;
    const typeRow = card.querySelector('.remote-card-type-row');
    if (typeRow) typeRow.appendChild(speedBadge);
  }
  if (status !== 'MOUNTED') {
    speedBadge.classList.remove('active');
    speedBadge.innerText = '';
  }

  // Find or create path display
  let pathDisplay = card.querySelector('.remote-card-path');
  if (!pathDisplay) {
    pathDisplay = document.createElement('div');
    pathDisplay.className = 'remote-card-path';
    const info = card.querySelector('.remote-card-info');
    if (info) info.appendChild(pathDisplay);
  }
  
  const baseMountPath = originalSettings['prefkey002-base-mount-path'] || '';
  if (status === 'MOUNTED') {
    pathDisplay.style.display = 'inline-flex';
    pathDisplay.innerText = `Mounted at: ${baseMountPath}\\${profile}`;
  } else if (status === 'WATCHED') {
    pathDisplay.style.display = 'inline-flex';
    pathDisplay.innerText = `Watching at: ${baseMountPath}\\${profile}`;
  } else {
    pathDisplay.style.display = 'none';
  }
  
  // Update activity timestamp
  let activityEl = card.querySelector('.remote-card-activity');
  if (!activityEl) {
    activityEl = document.createElement('div');
    activityEl.className = 'remote-card-activity';
    const info = card.querySelector('.remote-card-info');
    if (info) info.appendChild(activityEl);
  }
  
  if (lastActivities[profile]) {
    const act = lastActivities[profile];
    if (act.state === 'MOUNTED') {
      activityEl.innerText = `Mounted since: ${act.time}`;
    } else if (act.state === 'MOUNTING') {
      activityEl.innerText = `Mounting started at: ${act.time}`;
    } else if (act.state === 'UNMOUNTING') {
      activityEl.innerText = `Disconnecting at: ${act.time}`;
    } else if (act.state === 'WATCHED') {
      activityEl.innerText = `Watching since: ${act.time}`;
    } else if (act.state === 'SYNCING' || act.state === 'BUSSY') {
      activityEl.innerText = `Active sync starting at: ${act.time}`;
    } else if (act.state === 'ERROR') {
      activityEl.innerText = `Error occurred at: ${act.time}`;
    } else {
      activityEl.innerText = `Disconnected at: ${act.time}`;
    }
  } else {
    activityEl.innerText = '';
  }
  
  // Update primary action buttons in card actions container
  const actionsContainer = card.querySelector('.remote-card-actions');
  if (actionsContainer) {
    actionsContainer.innerHTML = '';
    
    // Add primary actions based on status
    if (status === 'MOUNTED') {
      const btnUnmount = document.createElement('button');
      btnUnmount.className = 'btn btn-primary btn-danger-hover';
      btnUnmount.innerText = 'Disconnect';
      btnUnmount.title = 'Unmount this drive and stop the connection';
      btnUnmount.addEventListener('click', async () => {
        btnUnmount.disabled = true;
        btnUnmount.innerText = 'Disconnecting...';
        await ipcRenderer.invoke('unmount-profile', profile);
      });
      
      const btnOpen = document.createElement('button');
      btnOpen.className = 'btn btn-primary';
      btnOpen.innerText = 'Open Folder';
      btnOpen.title = 'Open the mounted folder in Windows Explorer';
      btnOpen.addEventListener('click', async () => {
        await ipcRenderer.invoke('open-folder', profile);
      });

      const btnPlay = document.createElement('button');
      btnPlay.className = 'btn btn-play-media';
      btnPlay.innerText = '▶ Play';
      btnPlay.title = 'Browse folders and choose a video to play in VLC / MPV';
      btnPlay.addEventListener('click', () => {
        openMediaBrowserModal(profile);
      });
      
      actionsContainer.appendChild(btnUnmount);
      actionsContainer.appendChild(btnOpen);
      actionsContainer.appendChild(btnPlay);
      
    } else if (status === 'WATCHED') {
      const btnUnwatch = document.createElement('button');
      btnUnwatch.className = 'btn btn-primary btn-danger-hover';
      btnUnwatch.innerText = 'Stop Watching';
      btnUnwatch.title = 'Stop monitoring this folder for changes';
      btnUnwatch.addEventListener('click', async () => {
        btnUnwatch.disabled = true;
        btnUnwatch.innerText = 'Stopping...';
        await ipcRenderer.invoke('unwatch-profile', profile);
      });
      
      const btnSync = document.createElement('button');
      btnSync.className = 'btn btn-primary btn-success-hover';
      btnSync.innerText = 'Sync Now';
      btnSync.title = 'Force an immediate sync of this folder';
      btnSync.addEventListener('click', async () => {
        btnSync.disabled = true;
        btnSync.innerText = 'Syncing...';
        await ipcRenderer.invoke('sync-profile', profile);
      });
      
      const btnOpen = document.createElement('button');
      btnOpen.className = 'btn btn-primary';
      btnOpen.innerText = 'Open Folder';
      btnOpen.title = 'Open the watched folder in Windows Explorer';
      btnOpen.addEventListener('click', async () => {
        await ipcRenderer.invoke('open-folder', profile);
      });
      
      actionsContainer.appendChild(btnUnwatch);
      actionsContainer.appendChild(btnSync);
      actionsContainer.appendChild(btnOpen);
      
    } else if (status === 'MOUNTING' || status === 'UNMOUNTING' || status === 'SYNCING' || status === 'BUSSY') {
      const btnBusy = document.createElement('button');
      btnBusy.className = 'btn btn-primary';
      btnBusy.disabled = true;
      btnBusy.innerText = status === 'MOUNTING' ? 'Mounting...' : (status === 'UNMOUNTING' ? 'Disconnecting...' : 'Syncing...');
      btnBusy.title = 'Operation in progress';
      
      actionsContainer.appendChild(btnBusy);
      
    } else {
      const btnMount = document.createElement('button');
      btnMount.className = 'btn btn-primary btn-success-hover';
      btnMount.innerText = 'Mount Drive';
      btnMount.title = 'Mount this remote as a virtual drive in Windows Explorer';
      btnMount.addEventListener('click', async () => {
        btnMount.disabled = true;
        btnMount.innerText = 'Mounting...';
        await ipcRenderer.invoke('mount-profile', profile);
      });
      
      const remoteType = (currentConfig[profile] && currentConfig[profile].type || '').toLowerCase();
      const isReadOnly = READONLY_PROVIDERS.includes(remoteType);

      const btnWatch = document.createElement('button');
      btnWatch.className = 'btn btn-primary btn-info-hover';
      btnWatch.innerText = 'Watch Folder';
      btnWatch.title = isReadOnly
        ? 'Read-only remote: Watch Mode cannot upload changes; use Mount Drive instead'
        : 'Watch the local folder and automatically sync changes to the cloud';
      btnWatch.addEventListener('click', async () => {
        if (isReadOnly) {
          const proceed = confirm(`"${profile}" is a read-only (${remoteType.toUpperCase()}) remote. Watch Folder downloads all files locally and cannot upload changes.\n\nUse "Mount Drive" instead to browse without downloading everything. Continue anyway?`);
          if (!proceed) return;
        }
        btnWatch.disabled = true;
        btnWatch.innerText = 'Watching...';
        await ipcRenderer.invoke('watch-profile', profile);
      });
      
      actionsContainer.appendChild(btnMount);
      actionsContainer.appendChild(btnWatch);
    }

    const divider = document.createElement('span');
    divider.className = 'remote-actions-divider';
    actionsContainer.appendChild(divider);
    
    // Append secondary controls: Edit, Test, Backup, Logs, Delete
    // CRITICAL: Edit button must be first btn-secondary inside card actions
    const btnEdit = document.createElement('button');
    btnEdit.className = 'btn btn-secondary';
    btnEdit.innerText = 'Edit';
    btnEdit.title = 'Modify this connection\'s configurations';
    btnEdit.addEventListener('click', () => {
      openEditRemoteModal(profile);
    });

    const btnTest = document.createElement('button');
    btnTest.className = 'btn btn-secondary';
    btnTest.innerText = 'Test';
    btnTest.title = 'Test connectivity and list top-level folders';
    btnTest.addEventListener('click', async () => {
      btnTest.disabled = true;
      btnTest.innerText = 'Testing...';
      const res = await ipcRenderer.invoke('test-profile', profile);
      btnTest.disabled = false;
      btnTest.innerText = 'Test';
      if (res.success) {
        showToast(`${profile} Connected`, res.message || 'Connection successful!', 'success');
      } else {
        const msg = res.hint ? `${res.hint}\n(${res.error})` : (res.error || 'Connection test failed.');
        showToast(`${profile} Connection Failed`, msg, 'error');
      }
    });
    
    const btnBackup = document.createElement('button');
    btnBackup.className = 'btn btn-secondary';
    btnBackup.innerText = 'Backup';
    btnBackup.title = 'Backup configuration for this remote';
    btnBackup.addEventListener('click', async () => {
      btnBackup.disabled = true;
      btnBackup.innerText = 'Backing up...';
      const res = await ipcRenderer.invoke('backup-profile', profile);
      btnBackup.disabled = false;
      btnBackup.innerText = 'Backup';
      if (res.success) {
        showToast('Backup Success', `Configuration successfully backed up for ${profile}.`, 'success');
      } else {
        showToast('Backup Failed', res.error, 'error');
      }
    });
    
    const btnLogs = document.createElement('button');
    btnLogs.className = 'btn btn-secondary';
    btnLogs.innerText = 'Logs';
    btnLogs.title = 'Show detailed event log for this remote';
    btnLogs.addEventListener('click', async () => {
      await openLogViewerModal(profile);
    });
    
    const btnDelete = document.createElement('button');
    btnDelete.className = 'btn btn-secondary';
    btnDelete.style.backgroundColor = 'var(--danger-bg)';
    btnDelete.style.color = 'var(--danger-color)';
    btnDelete.style.border = '1px solid hsla(354, 70%, 54%, 0.3)';
    btnDelete.innerText = 'Delete';
    btnDelete.title = 'Remove this remote connection configuration';
    btnDelete.addEventListener('click', async () => {
      const isEngaged = await ipcRenderer.invoke('get-profile-status', profile);
      if (isEngaged !== 'DISCONNECTED') {
        showToast('Action Blocked', `Cannot delete remote "${profile}" because it is currently active (${isEngaged}). Please disconnect it first.`, 'warning');
        return;
      }
      
      if (confirm(`Are you sure you want to delete the configuration for "${profile}"? This will delete the remote in rclone. It cannot be undone.`)) {
        btnDelete.disabled = true;
        btnDelete.innerText = 'Deleting...';
        try {
          delete currentConfig[profile];
          const newContent = stringifyINI(currentConfig);
          const res = await ipcRenderer.invoke('write-config-file', newContent);
          if (res.success) {
            const optionsRegistryStr = originalSettings['hiddenkey013-profile-options'] || '{}';
            let optionsRegistry = {};
            try {
              optionsRegistry = JSON.parse(optionsRegistryStr);
            } catch (e) {}
            delete optionsRegistry[profile];
            await ipcRenderer.invoke('set-setting', { key: 'hiddenkey013-profile-options', val: JSON.stringify(optionsRegistry) });
            originalSettings['hiddenkey013-profile-options'] = JSON.stringify(optionsRegistry);

            showToast('Remote Deleted', `Successfully deleted configuration for "${profile}"`, 'success');
            await loadRemotesDashboard();
            await loadRemotes();
          } else {
            throw new Error(res.error);
          }
        } catch (err) {
          btnDelete.disabled = false;
          btnDelete.innerText = 'Delete';
          showToast('Error', `Failed to delete: ${err.message}`, 'error');
        }
      }
    });
    
    actionsContainer.appendChild(btnEdit);
    actionsContainer.appendChild(btnTest);
    actionsContainer.appendChild(btnBackup);
    actionsContainer.appendChild(btnLogs);
    actionsContainer.appendChild(btnDelete);
  }
}

// Load and populate remote cards in dashboard using the INI parser
async function loadRemotesDashboard() {
  const container = document.getElementById('remotes-list-container');
  container.innerHTML = '<div class="loading-state">Loading remotes...</div>';
  
  try {
    const text = await ipcRenderer.invoke('read-config-file');
    currentConfig = parseINI(text);
    // Fallback for encrypted rclone.conf files via rclone config dump
    if (Object.keys(currentConfig).length === 0 && text.trim().length > 0) {
      const dumped = await ipcRenderer.invoke('list-remotes-with-details');
      if (dumped && typeof dumped === 'object' && Object.keys(dumped).length > 0) {
        currentConfig = dumped;
      }
    }
    const remoteNames = Object.keys(currentConfig);
    
    if (remoteNames.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>No Remotes Configured Yet</h3>
          <p>Connect Google Drive, OneDrive, SFTP, WebDAV, or any HTTP directory server in seconds. Click below to add your first gateway.</p>
          <button class="btn btn-primary" id="btn-empty-add-remote">+ Add Your First Remote</button>
        </div>
      `;
      const emptyBtn = document.getElementById('btn-empty-add-remote');
      if (emptyBtn) {
        emptyBtn.addEventListener('click', openAddRemoteModal);
      }
      updateDashboardStats();
      return;
    }
    
    container.innerHTML = '';
    
    for (const name of remoteNames) {
      const details = currentConfig[name];
      const type = details.type || 'unknown';
      const friendlyType = getFriendlyProviderName(type);
      
      const card = document.createElement('div');
      card.className = 'remote-card';
      card.id = `remote-card-${name}`;
      
      const visualWrapper = document.createElement('div');
      visualWrapper.className = 'remote-card-visual-wrapper';
      
      const iconContainer = document.createElement('div');
      iconContainer.className = 'remote-card-icon-container';
      iconContainer.innerHTML = getProviderSVG(type);
      
      const info = document.createElement('div');
      info.className = 'remote-card-info';
      
      const nameSpan = document.createElement('span');
      nameSpan.className = 'remote-card-name';
      nameSpan.innerText = name;
      
      const typeRow = document.createElement('div');
      typeRow.className = 'remote-card-type-row';
      
      const badge = document.createElement('span');
      badge.className = 'remote-badge';
      badge.innerText = friendlyType;
      
      typeRow.appendChild(badge);
      if (READONLY_PROVIDERS.includes(type.toLowerCase())) {
        const roBadge = document.createElement('span');
        roBadge.className = 'readonly-badge';
        roBadge.innerText = 'Read-Only';
        roBadge.title = 'HTTP remotes are read-only; Mount Drive is recommended.';
        typeRow.appendChild(roBadge);
      }
      let isAlwaysMount = false;
      try {
        const optsReg = JSON.parse(originalSettings['hiddenkey013-profile-options'] || '{}');
        isAlwaysMount = !!(optsReg[name] && optsReg[name].autoMount);
      } catch (e) {}

      const alwaysMountLabel = document.createElement('label');
      alwaysMountLabel.className = 'card-always-mount-toggle';
      alwaysMountLabel.title = 'Always Mount: automatically mount on startup & reconnect. Note: uses background RAM and may slow Explorer if the server goes offline.';
      const alwaysMountChk = document.createElement('input');
      alwaysMountChk.type = 'checkbox';
      alwaysMountChk.checked = isAlwaysMount;
      alwaysMountChk.addEventListener('change', async () => {
        const enabled = alwaysMountChk.checked;
        let optsReg = {};
        try {
          optsReg = JSON.parse(originalSettings['hiddenkey013-profile-options'] || '{}');
        } catch (e) {}
        if (!optsReg[name]) optsReg[name] = {};
        if (enabled) {
          optsReg[name].autoMount = true;
        } else {
          delete optsReg[name].autoMount;
          if (Object.keys(optsReg[name]).length === 0) delete optsReg[name];
        }
        const serialized = JSON.stringify(optsReg);
        await ipcRenderer.invoke('set-setting', { key: 'hiddenkey013-profile-options', val: serialized });
        originalSettings['hiddenkey013-profile-options'] = serialized;

        if (enabled) {
          showToast(
            `Always Mount Enabled (${name})`,
            'Warning: Keeping drives mounted 24/7 uses background RAM, keeps WinFsp handles open, and can slow File Explorer if the server goes offline.',
            'warning'
          );
        } else {
          showToast('Always Mount Disabled', `"${name}" will no longer auto-mount on startup.`, 'info');
        }
      });
      const alwaysMountText = document.createElement('span');
      alwaysMountText.innerText = 'Always Mount';
      alwaysMountLabel.appendChild(alwaysMountChk);
      alwaysMountLabel.appendChild(alwaysMountText);
      typeRow.appendChild(alwaysMountLabel);
      info.appendChild(nameSpan);
      info.appendChild(typeRow);
      
      visualWrapper.appendChild(iconContainer);
      visualWrapper.appendChild(info);
      card.appendChild(visualWrapper);
      
      const actions = document.createElement('div');
      actions.className = 'remote-card-actions';
      card.appendChild(actions);
      
      container.appendChild(card);
      
      // Fetch initial status and update card
      const status = await ipcRenderer.invoke('get-profile-status', name);
      updateRemoteCardStatus(name, card, status);
    }
    updateDashboardStats();
    applyDashboardFilters();
  } catch (err) {
    container.innerHTML = `<div class="empty-state" style="color: var(--danger-color);">Error loading remotes: ${err.message}</div>`;
  }
}

// INI Parsing and Stringifying Utilities
function parseINI(text) {
  const lines = text.split(/\r?\n/);
  const config = {};
  let currentSection = null;

  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) {
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      currentSection = line.substring(1, line.length - 1).trim();
      config[currentSection] = {};
      continue;
    }

    if (currentSection) {
      const eqIdx = line.indexOf('=');
      if (eqIdx !== -1) {
        const key = line.substring(0, eqIdx).trim();
        const value = line.substring(eqIdx + 1).trim();
        config[currentSection][key] = value;
      }
    }
  }

  return config;
}

function stringifyINI(configObj) {
  let text = '';
  for (const [sectionName, keys] of Object.entries(configObj)) {
    text += `[${sectionName}]\n`;
    for (const [key, value] of Object.entries(keys)) {
      text += `${key} = ${value}\n`;
    }
    text += '\n';
  }
  return text;
}

// Open remote config editor in Add mode
async function openAddRemoteModal() {
  await ensureProvidersLoaded();
  const nameInput = document.getElementById('editor-remote-name');
  const typeSelect = document.getElementById('editor-remote-type');
  
  nameInput.value = '';
  nameInput.disabled = false;
  
  typeSelect.value = '';
  typeSelect.disabled = false;
  
  const customSearch = document.getElementById('custom-provider-search');
  if (customSearch) {
    customSearch.value = '';
    customSearch.disabled = false;
  }
  populateCustomProviderSelect('');

  const customSelect = document.getElementById('custom-provider-select');
  if (customSelect) {
    customSelect.disabled = false;
  }
  
  syncProviderCards('', true); // Clear visual selection grid active states
  document.getElementById('dynamic-form-fields').innerHTML = '';
  document.getElementById('btn-editor-save').disabled = true;
  
  document.getElementById('editor-remote-skip-ssl').checked = false;
  const autoMountEl = document.getElementById('editor-remote-auto-mount');
  if (autoMountEl) autoMountEl.checked = false;
  const autoWarnEl = document.getElementById('editor-always-mount-warning');
  if (autoWarnEl) autoWarnEl.style.display = 'none';
  const streamModeEl = document.getElementById('editor-remote-streaming-mode');
  if (streamModeEl) streamModeEl.checked = false;
  
  document.getElementById('editor-title').innerText = 'New Remote Connection';
  document.getElementById('editor-subtitle').innerText = 'Create a new storage connection directly in rclone.conf';
  
  document.getElementById('config-editor-modal').style.display = 'flex';
}

// Open remote config editor in Edit mode
async function openEditRemoteModal(remoteName) {
  await ensureProvidersLoaded();
  const nameInput = document.getElementById('editor-remote-name');
  const typeSelect = document.getElementById('editor-remote-type');
  const saveBtn = document.getElementById('btn-editor-save');
  
  const details = currentConfig[remoteName] || {};
  const type = details.type || '';
  
  nameInput.value = remoteName;
  nameInput.disabled = true;
  
  typeSelect.value = type;
  typeSelect.disabled = true;
  
  const customSearch = document.getElementById('custom-provider-search');
  if (customSearch) {
    customSearch.value = '';
    customSearch.disabled = true;
  }
  populateCustomProviderSelect('', type);

  const customSelect = document.getElementById('custom-provider-select');
  if (customSelect) {
    customSelect.disabled = true;
  }
  
  syncProviderCards(type); // Select corresponding visual card
  renderRemoteForm(type, details);
  saveBtn.disabled = false;
  
  const optionsRegistryStr = originalSettings['hiddenkey013-profile-options'] || '{}';
  let optionsRegistry = {};
  try {
    optionsRegistry = JSON.parse(optionsRegistryStr);
  } catch (e) {}
  const skipSsl = optionsRegistry[remoteName] ? !!optionsRegistry[remoteName].skipSsl : false;
  document.getElementById('editor-remote-skip-ssl').checked = skipSsl;
  const autoMountEl = document.getElementById('editor-remote-auto-mount');
  if (autoMountEl) {
    autoMountEl.checked = optionsRegistry[remoteName] ? !!optionsRegistry[remoteName].autoMount : false;
    const autoWarnEl = document.getElementById('editor-always-mount-warning');
    if (autoWarnEl) autoWarnEl.style.display = autoMountEl.checked ? 'block' : 'none';
  }
  const streamModeEl = document.getElementById('editor-remote-streaming-mode');
  if (streamModeEl) {
    const savedStream = optionsRegistry[remoteName] && optionsRegistry[remoteName].streamingMode;
    streamModeEl.checked = savedStream !== undefined ? !!savedStream : (type.toLowerCase() === 'http');
  }

  document.getElementById('editor-title').innerText = `Edit Remote: ${remoteName}`;
  document.getElementById('editor-subtitle').innerText = `Modifying [${remoteName}] inside rclone.conf`;
  
  document.getElementById('config-editor-modal').style.display = 'flex';
}

// Dynamic Config Form Generator
function renderRemoteForm(providerName, currentValues = {}) {
  const container = document.getElementById('dynamic-form-fields');
  container.innerHTML = '';
  
  const provider = allProviders.find(p => p.name === providerName.trim().toLowerCase());
  if (!provider) {
    return;
  }
  
  // Render form section header
  const providerTitle = document.createElement('div');
  providerTitle.className = 'form-section-title';
  providerTitle.innerText = `${provider.description} Settings`;
  container.appendChild(providerTitle);
  
  const basicContainer = document.createElement('div');
  basicContainer.style.display = 'flex';
  basicContainer.style.flexDirection = 'column';
  basicContainer.style.gap = '15px';
  container.appendChild(basicContainer);
  
  const advancedContainer = document.createElement('div');
  advancedContainer.id = 'advanced-form-fields';
  advancedContainer.style.display = 'none';
  advancedContainer.style.flexDirection = 'column';
  advancedContainer.style.gap = '15px';
  
  let hasAdvanced = false;
  
  // Sort options: required first
  const sortedOptions = [...provider.options].sort((a, b) => {
    if (a.required && !b.required) return -1;
    if (!a.required && b.required) return 1;
    return 0;
  });
  
  sortedOptions.forEach(option => {
    const fieldItem = document.createElement('div');
    fieldItem.className = 'setting-item';
    fieldItem.dataset.name = option.name;
    fieldItem.dataset.type = option.type;
    fieldItem.dataset.required = option.required ? 'true' : 'false';
    fieldItem.dataset.password = option.isPassword ? 'true' : 'false';
    
    const label = document.createElement('label');
    label.htmlFor = `field-${option.name}`;
    label.innerText = option.name.replace(/_/g, ' ');
    if (option.required) {
      const req = document.createElement('span');
      req.style.color = 'var(--danger-color)';
      req.style.marginLeft = '4px';
      req.innerText = '*';
      label.appendChild(req);
    }
    fieldItem.appendChild(label);
    
    let controlEl;
    let helperEl = null;
    
    if (option.type === 'bool') {
      const buttonContainer = document.createElement('div');
      buttonContainer.className = 'yes-no-buttons';
      buttonContainer.id = `field-${option.name}`;
      
      const btnYes = document.createElement('button');
      btnYes.className = 'yes-no-btn';
      btnYes.innerText = 'Yes';
      btnYes.type = 'button';
      
      const btnNo = document.createElement('button');
      btnNo.className = 'yes-no-btn';
      btnNo.innerText = 'No';
      btnNo.type = 'button';
      
      const currentVal = currentValues[option.name] !== undefined ? currentValues[option.name] : option.default;
      const isYes = String(currentVal).toLowerCase() === 'true';
      
      if (isYes) {
        btnYes.classList.add('active');
      } else {
        btnNo.classList.add('active');
      }
      
      btnYes.addEventListener('click', () => {
        btnYes.classList.add('active');
        btnNo.classList.remove('active');
        buttonContainer.dataset.value = 'true';
      });
      
      btnNo.addEventListener('click', () => {
        btnNo.classList.add('active');
        btnYes.classList.remove('active');
        buttonContainer.dataset.value = 'false';
      });
      
      buttonContainer.dataset.value = isYes ? 'true' : 'false';
      buttonContainer.classList.add('editor-field-input');
      
      buttonContainer.appendChild(btnYes);
      buttonContainer.appendChild(btnNo);
      controlEl = buttonContainer;
      
    } else if (option.isPassword === true) {
      const wrapper = document.createElement('div');
      wrapper.className = 'password-input-wrapper';
      
      const input = document.createElement('input');
      input.type = 'password';
      input.id = `field-${option.name}`;
      input.className = 'editor-field-input';
      input.value = currentValues[option.name] !== undefined ? currentValues[option.name] : (option.default || '');
      
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'password-toggle-btn';
      toggle.innerText = 'Show';
      
      toggle.addEventListener('click', () => {
        if (input.type === 'password') {
          input.type = 'text';
          toggle.innerText = 'Hide';
        } else {
          input.type = 'password';
          toggle.innerText = 'Show';
        }
      });
      
      wrapper.appendChild(input);
      wrapper.appendChild(toggle);
      controlEl = wrapper;
      
    } else if (option.name === 'token') {
      const wrapper = document.createElement('div');
      wrapper.className = 'input-with-action';
      
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `field-${option.name}`;
      input.className = 'editor-field-input';
      input.value = currentValues[option.name] !== undefined ? currentValues[option.name] : (option.default || '');
      
      const authBtn = document.createElement('button');
      authBtn.type = 'button';
      authBtn.className = 'btn btn-primary';
      authBtn.innerText = 'Authorize in Browser';
      authBtn.addEventListener('click', () => {
        triggerOAuthFlow(providerName, option.name);
      });
      
      wrapper.appendChild(input);
      wrapper.appendChild(authBtn);
      controlEl = wrapper;
      
    } else if (option.examples && option.examples.length > 0 && option.exclusive) {
      const select = document.createElement('select');
      select.className = 'styled-select editor-field-input';
      select.id = `field-${option.name}`;
      
      if (!option.required) {
        const optEmpty = document.createElement('option');
        optEmpty.value = '';
        optEmpty.innerText = '-- Choose an option --';
        select.appendChild(optEmpty);
      }
      
      option.examples.forEach(ex => {
        const opt = document.createElement('option');
        opt.value = ex.value;
        opt.innerText = ex.help ? `${ex.value} (${ex.help})` : ex.value;
        
        const selectedVal = currentValues[option.name] !== undefined ? currentValues[option.name] : option.default;
        if (String(ex.value) === String(selectedVal)) {
          opt.selected = true;
        }
        select.appendChild(opt);
      });
      controlEl = select;
      
    } else {
      const input = document.createElement('input');
      input.type = option.type === 'int' ? 'number' : 'text';
      input.id = `field-${option.name}`;
      input.className = 'editor-field-input';
      input.value = currentValues[option.name] !== undefined ? currentValues[option.name] : (option.default || '');
      if (option.type === 'int') {
        input.step = '1';
      }
      controlEl = input;
      
      if (option.examples && option.examples.length > 0) {
        const helperSelect = document.createElement('select');
        helperSelect.className = 'styled-select';
        helperSelect.style.marginTop = '6px';
        helperSelect.style.fontSize = '0.85rem';
        helperSelect.style.padding = '6px 10px';
        
        const optDefault = document.createElement('option');
        optDefault.value = '';
        optDefault.innerText = '-- Choose an example --';
        helperSelect.appendChild(optDefault);
        
        option.examples.forEach(ex => {
          const opt = document.createElement('option');
          opt.value = ex.value;
          opt.innerText = ex.help ? `${ex.value} (${ex.help})` : ex.value;
          helperSelect.appendChild(opt);
        });
        
        helperSelect.addEventListener('change', (e) => {
          if (e.target.value) {
            input.value = e.target.value;
          }
        });
        helperEl = helperSelect;
      }
    }
    
    fieldItem.appendChild(controlEl);
    if (helperEl) {
      fieldItem.appendChild(helperEl);
    }
    
    if (option.help) {
      const hint = document.createElement('span');
      hint.className = 'hint';
      hint.innerText = option.help;
      fieldItem.appendChild(hint);
    }
    
    if (option.advanced) {
      hasAdvanced = true;
      advancedContainer.appendChild(fieldItem);
    } else {
      basicContainer.appendChild(fieldItem);
    }
  });
  
  if (hasAdvanced) {
    const toggleContainer = document.createElement('div');
    toggleContainer.className = 'advanced-toggle-container';
    
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-secondary advanced-toggle-btn';
    
    const toggleText = document.createElement('span');
    toggleText.innerText = 'Show Advanced Settings';
    
    const toggleIcon = document.createElement('span');
    toggleIcon.className = 'advanced-toggle-icon';
    toggleIcon.innerText = '▼';
    
    toggleBtn.appendChild(toggleText);
    toggleBtn.appendChild(toggleIcon);
    
    toggleBtn.addEventListener('click', () => {
      const isVisible = advancedContainer.style.display === 'flex';
      if (isVisible) {
        advancedContainer.style.display = 'none';
        toggleText.innerText = 'Show Advanced Settings';
        toggleIcon.classList.remove('open');
      } else {
        advancedContainer.style.display = 'flex';
        toggleText.innerText = 'Hide Advanced Settings';
        toggleIcon.classList.add('open');
      }
    });
    
    toggleContainer.appendChild(toggleBtn);
    container.appendChild(toggleContainer);
    container.appendChild(advancedContainer);
  }
}

// OAuth Helper Trigger
function triggerOAuthFlow(provider, tokenFieldName) {
  const clientIdEl = document.getElementById('field-client_id');
  const clientSecretEl = document.getElementById('field-client_secret');
  
  const clientId = clientIdEl ? clientIdEl.value.trim() : '';
  const clientSecret = clientSecretEl ? clientSecretEl.value.trim() : '';
  
  runOAuthAuthorize(provider, clientId, clientSecret, tokenFieldName);
}

async function runOAuthAuthorize(provider, clientId, clientSecret, tokenFieldName) {
  const overlay = document.getElementById('oauth-waiting-overlay');
  overlay.style.display = 'flex';
  
  try {
    const res = await ipcRenderer.invoke('run-oauth-authorize', { provider, clientId, clientSecret });
    if (res.success && res.token) {
      const input = document.getElementById(`field-${tokenFieldName}`);
      if (input) {
        input.value = res.token;
      }
    } else if (res.error) {
      if (overlay.style.display === 'flex') {
        alert(`OAuth Authorization failed: ${res.error}`);
      }
    }
  } catch (err) {
    if (overlay.style.display === 'flex') {
      alert(`OAuth Authorization error: ${err.message}`);
    }
  } finally {
    overlay.style.display = 'none';
  }
}

// Save Remote Configuration
async function saveRemote() {
  const nameInput = document.getElementById('editor-remote-name');
  const typeSelect = document.getElementById('editor-remote-type');
  const saveBtn = document.getElementById('btn-editor-save');
  
  const name = nameInput.value.trim();
  const type = typeSelect.value.trim().toLowerCase();
  
  if (!name) {
    alert('Please enter a remote name.');
    nameInput.focus();
    return;
  }
  
  if (!name.match(/^[a-zA-Z0-9_\-]+$/)) {
    alert('Remote name can only contain letters, numbers, dashes, and underscores (no spaces).');
    nameInput.focus();
    return;
  }
  
  if (!type) {
    alert('Please select a storage provider type.');
    typeSelect.focus();
    return;
  }
  
  const isEditMode = nameInput.disabled;
  if (!isEditMode) {
    if (currentConfig[name]) {
      alert(`A remote named "${name}" already exists. Please choose a unique name.`);
      nameInput.focus();
      return;
    }
  }
  
  const fieldItems = document.querySelectorAll('#dynamic-form-fields .setting-item');
  const fieldsToSave = { type };
  
  for (const item of fieldItems) {
    const fieldName = item.dataset.name;
    const fieldType = item.dataset.type;
    const isRequired = item.dataset.required === 'true';
    const isPassword = item.dataset.password === 'true';
    
    let val = '';
    if (fieldType === 'bool') {
      const btnContainer = document.getElementById(`field-${fieldName}`);
      val = btnContainer ? btnContainer.dataset.value : 'false';
    } else {
      const input = document.getElementById(`field-${fieldName}`);
      val = input ? input.value : '';
      if (!isPassword) {
        val = val.trim();
      }
    }
    
    if (isRequired && val.trim() === '') {
      alert(`The field "${fieldName.replace(/_/g, ' ')}" is required.`);
      const input = document.getElementById(`field-${fieldName}`);
      if (input) input.focus();
      return;
    }
    
    if (val !== '') {
      if (isPassword) {
        const originalVal = currentConfig[name] ? currentConfig[name][fieldName] : undefined;
        if (originalVal === undefined || val !== originalVal) {
          try {
            const obscureRes = await ipcRenderer.invoke('obscure-password', val);
            if (obscureRes.success) {
              val = obscureRes.obscured;
            } else {
              throw new Error(obscureRes.error);
            }
          } catch (e) {
            alert(`Failed to obscure password for "${fieldName}": ${e.message}`);
            return;
          }
        }
      }
      fieldsToSave[fieldName] = val;
    }
  }
  
  saveBtn.disabled = true;
  saveBtn.innerText = 'Saving...';
  
  try {
    currentConfig[name] = fieldsToSave;
    const newContent = stringifyINI(currentConfig);
    const res = await ipcRenderer.invoke('write-config-file', newContent);
    
    if (res.success) {
      const optionsRegistryStr = originalSettings['hiddenkey013-profile-options'] || '{}';
      let optionsRegistry = {};
      try {
        optionsRegistry = JSON.parse(optionsRegistryStr);
      } catch (e) {}
      const skipSsl = document.getElementById('editor-remote-skip-ssl').checked;
      const autoMount = !!document.getElementById('editor-remote-auto-mount')?.checked;
      const streamingMode = !!document.getElementById('editor-remote-streaming-mode')?.checked;
      const profileOptEntry = {};
      if (skipSsl) profileOptEntry.skipSsl = true;
      if (autoMount) profileOptEntry.autoMount = true;
      if (streamingMode) profileOptEntry.streamingMode = true;

      if (Object.keys(profileOptEntry).length > 0) {
        optionsRegistry[name] = profileOptEntry;
      } else {
        delete optionsRegistry[name];
      }
      await ipcRenderer.invoke('set-setting', { key: 'hiddenkey013-profile-options', val: JSON.stringify(optionsRegistry) });
      originalSettings['hiddenkey013-profile-options'] = JSON.stringify(optionsRegistry);

      document.getElementById('config-editor-modal').style.display = 'none';
      await loadRemotesDashboard();
      await loadRemotes();
    } else {
      throw new Error(res.error);
    }
  } catch (err) {
    alert(`Error saving configuration: ${err.message}`);
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerText = 'Save Configuration';
  }
}

// IPC Listener for OAuth URL
ipcRenderer.on('oauth-url-received', (event, url) => {
  oauthOpenUrl = url;
  document.getElementById('oauth-waiting-overlay').style.display = 'flex';
});

// Helper to return beautiful modern inline SVG icons for storage providers
function getProviderSVG(type) {
  const t = type.toLowerCase().trim();
  switch (t) {
    case 'drive':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M15.43 14.85h-6.86l-3.43-5.93 3.43-5.92h6.86l3.43 5.92-3.43 5.93z" fill="none"/>
        <path d="M19.43 12.9l-6.86-11.9H5.7l6.87 11.9h6.86z" fill="#FFC107"/>
        <path d="M9.14 22l3.43-5.95h11.14L20.29 22H9.14z" fill="#4CAF50"/>
        <path d="M1.71 14.85l3.43-5.95h13.72l-3.43 5.95H1.71z" fill="#2196F3"/>
      </svg>`;
    case 'onedrive':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" fill="#0078D4"/>
      </svg>`;
    case 'dropbox':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M6 2l6 4-6 4-6-4 6-4zm12 0l6 4-6 4-6-4 6-4zM6 14l6 4-6 4-6-4 6-4zm12 0l6 4-6 4-6-4 6-4zM6 10l6-4 6 4-6 4-6-4zm6 9.5l6-3.8v2.3l-6 3.7-6-3.7v-2.3l6 3.8z" fill="#0061FE"/>
      </svg>`;
    case 'sftp':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="2" y="3" width="20" height="14" rx="2" stroke="#4a90e2" stroke-width="2" fill="rgba(74,144,226,0.1)"/>
        <line x1="6" y1="21" x2="18" y2="21" stroke="#4a90e2" stroke-width="2" stroke-linecap="round"/>
        <line x1="12" y1="17" x2="12" y2="21" stroke="#4a90e2" stroke-width="2"/>
        <path d="M6 7l3 3-3 3" stroke="#4a90e2" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <line x1="10" y1="13" x2="14" y2="13" stroke="#4a90e2" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    case 's3':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2L3 7v10l9 5 9-5V7l-9-5z" stroke="#ff9900" stroke-width="2" stroke-linejoin="round" fill="rgba(255,153,0,0.1)"/>
        <path d="M12 22V12M3 7l9 5 9-5" stroke="#ff9900" stroke-width="2"/>
      </svg>`;
    case 'mega':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="12" cy="12" r="10" fill="#D8232A"/>
        <path d="M6 16.5V7.5L12 12.5L18 7.5V16.5H15.5V11L12 14L8.5 11V16.5H6Z" fill="white"/>
      </svg>`;
    case 'ftp':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="4" y="2" width="16" height="6" rx="1" stroke="#a5b1c2" stroke-width="2" fill="rgba(165,177,194,0.1)"/>
        <rect x="4" y="10" width="16" height="6" rx="1" stroke="#a5b1c2" stroke-width="2" fill="rgba(165,177,194,0.1)"/>
        <circle cx="8" cy="5" r="1" fill="#4CAF50"/>
        <circle cx="8" cy="13" r="1" fill="#4CAF50"/>
        <path d="M12 16v3M6 19h12" stroke="#a5b1c2" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    case 'webdav':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M4 6a2 2 0 012-2h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V6z" stroke="#00d2d3" stroke-width="2" fill="rgba(0,210,211,0.1)"/>
        <path d="M8 12h8M12 8v8" stroke="#00d2d3" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    case 'custom':
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75l-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H7c0-2.76 2.24-5 5-5s5 2.24 5 5c0 1.04-.42 1.99-1.07 2.25z" fill="#718093"/>
      </svg>`;
    default:
      return `<svg viewBox="0 0 24 24" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z" stroke="#718093" stroke-width="2" fill="rgba(113,128,147,0.1)"/>
      </svg>`;
  }
}

// Sync provider cards selection states based on current provider type value
function syncProviderCards(selectedType, forceClear = false) {
  const normType = (selectedType || '').trim().toLowerCase();
  const hardcodedTypes = ['drive', 'onedrive', 'dropbox', 'sftp', 's3', 'mega', 'ftp', 'webdav'];
  const cards = document.querySelectorAll('.provider-card');
  const customContainer = document.getElementById('custom-provider-select-container');
  const customSelect = document.getElementById('custom-provider-select');
  const customCard = document.getElementById('provider-card-custom');

  if (forceClear) {
    cards.forEach(card => card.classList.remove('active'));
    if (customCard) customCard.classList.remove('active');
    if (customContainer) customContainer.style.display = 'none';
    if (customSelect) customSelect.value = '';
    return;
  }

  let matchedHardcoded = false;
  cards.forEach(card => {
    const type = card.dataset.type;
    if (type === 'custom') return; // Handled separately below
    if (type === normType) {
      card.classList.add('active');
      matchedHardcoded = true;
    } else {
      card.classList.remove('active');
    }
  });

  if (normType && !matchedHardcoded) {
    if (customCard) customCard.classList.add('active');
    if (customContainer) customContainer.style.display = 'block';
    if (customSelect) customSelect.value = normType;
  } else if (customCard && customCard.classList.contains('active') && !matchedHardcoded) {
    if (customContainer) customContainer.style.display = 'block';
  } else {
    if (customCard) customCard.classList.remove('active');
    if (customContainer) customContainer.style.display = 'none';
  }
}

// Dynamic dashboard overview panel statistics update
function updateDashboardStats() {
  const cards = document.querySelectorAll('.remote-card');
  let activeMounts = 0;
  let activeWatchers = 0;
  
  cards.forEach(card => {
    const badge = card.querySelector('.status-badge');
    if (badge) {
      if (badge.classList.contains('mounted')) {
        activeMounts++;
      } else if (badge.classList.contains('watching')) {
        activeWatchers++;
      }
    }
  });
  
  const statTotal = document.getElementById('stat-total-remotes');
  const statMounts = document.getElementById('stat-active-mounts');
  const statWatchers = document.getElementById('stat-active-watchers');
  
  if (statTotal) statTotal.innerText = cards.length;
  if (statMounts) statMounts.innerText = activeMounts;
  if (statWatchers) statWatchers.innerText = activeWatchers;

  const btnDisconnectAll = document.getElementById('btn-disconnect-all');
  if (btnDisconnectAll) {
    btnDisconnectAll.disabled = (activeMounts + activeWatchers) === 0;
  }
}

// Format bytes/sec into human-readable streaming speed
function formatTransferSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return '';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  if (bytesPerSec >= 1024) {
    return `${Math.round(bytesPerSec / 1024)} KB/s`;
  }
  return `${Math.round(bytesPerSec)} B/s`;
}

// Format file size into human-readable MB/GB
function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

async function triggerDownloadToPc(profile, relPath, label) {
  const destFolder = await ipcRenderer.invoke('browse-folder');
  if (!destFolder) return;

  const bar = document.getElementById('media-download-progress');
  const txt = document.getElementById('media-download-progress-text');
  if (bar && txt) {
    bar.style.display = 'block';
    txt.innerText = `⬇ Starting 4-stream download of "${label}" to ${destFolder}...`;
  }
  showToast('Download Started', `Downloading "${label}" to ${destFolder} (4 streams)...`, 'info');

  const res = await ipcRenderer.invoke('download-remote-path', { profile, relPath, destFolder });
  if (bar) bar.style.display = 'none';
  if (res && res.success) {
    showToast('Download Complete', `Saved to ${res.destination}`, 'success');
  } else {
    showToast('Download Failed', (res && res.error) || 'Could not complete download.', 'error');
  }
}

async function triggerExtractArchiveToPc(profile, relPath, fileName) {
  const destFolder = await ipcRenderer.invoke('browse-folder');
  if (!destFolder) return;

  const bar = document.getElementById('media-download-progress');
  const txt = document.getElementById('media-download-progress-text');
  if (bar && txt) {
    bar.style.display = 'block';
    txt.innerText = `📦 Extracting "${fileName}" directly to ${destFolder}...`;
  }
  showToast('Extracting Archive', `Extracting "${fileName}" to ${destFolder}...`, 'info');

  const res = await ipcRenderer.invoke('extract-archive', { profile, relPath, destFolder });
  if (bar) bar.style.display = 'none';
  if (res && res.success) {
    showToast('Extraction Complete', `Extracted via ${res.tool} to ${res.destination}`, 'success');
  } else {
    showToast('Extraction Failed', (res && res.error) || 'Could not extract archive.', 'error');
  }
}

// Open In-App Visual Media, Games & Files Browser Modal
async function openMediaBrowserModal(profile) {
  mediaBrowserProfile = profile;
  mediaBrowserRelPath = '';
  mediaBrowserItems = [];
  mediaBrowserFolderCover = null;
  const searchEl = document.getElementById('media-browser-search');
  if (searchEl) searchEl.value = '';
  document.getElementById('media-browser-title').innerText = `▶ Browse & Play: ${profile}`;
  document.getElementById('media-browser-modal').style.display = 'flex';
  await loadMediaBrowserDir('');
}

async function loadMediaBrowserDir(relPath) {
  const listEl = document.getElementById('media-browser-list');
  const pathEl = document.getElementById('media-browser-path');
  const upBtn = document.getElementById('btn-media-up');
  const rarBanner = document.getElementById('media-rar-banner');
  const searchEl = document.getElementById('media-browser-search');
  if (searchEl) searchEl.value = '';

  mediaBrowserRelPath = relPath || '';
  if (pathEl) pathEl.innerText = mediaBrowserRelPath ? `${mediaBrowserProfile} / ${mediaBrowserRelPath}` : `${mediaBrowserProfile} /`;
  if (upBtn) upBtn.disabled = !mediaBrowserRelPath;
  if (rarBanner) rarBanner.style.display = 'none';
  if (listEl) listEl.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>Loading directory...</span></div>';

  const res = await ipcRenderer.invoke('list-mount-dir', { profile: mediaBrowserProfile, relPath: mediaBrowserRelPath });
  if (!res || !res.success) {
    mediaBrowserItems = [];
    mediaBrowserFolderCover = null;
    if (listEl) {
      listEl.innerHTML = `<div class="empty-state"><h3>Could not list folder</h3><p>${(res && res.error) || 'Make sure the drive is mounted.'}</p></div>`;
    }
    return;
  }

  mediaBrowserItems = res.items || [];
  mediaBrowserFolderCover = res.folderCoverUrl || null;
  if (rarBanner) rarBanner.style.display = res.hasMultiPartRar ? 'block' : 'none';
  renderMediaBrowserList();
}

function getItemVisualMeta(item) {
  const ctx = `${mediaBrowserProfile} ${mediaBrowserRelPath} ${item.name}`.toLowerCase();
  if (item.isVideo) return { artClass: 'art-movie', emoji: '🎬', badge: 'Video' };
  if (item.isArchive) return { artClass: 'art-game', emoji: '📦', badge: 'Archive' };
  if (item.isImage) return { artClass: 'art-folder', emoji: '🖼️', badge: 'Image' };
  if (item.isDoc) return { artClass: 'art-doc', emoji: '📄', badge: 'File' };
  if (ctx.includes('game') || ctx.includes('repack') || ctx.includes('iso')) return { artClass: 'art-game', emoji: '🎮', badge: 'Game' };
  if (ctx.includes('series') || ctx.includes('season') || ctx.includes('anime') || ctx.includes('s01')) return { artClass: 'art-series', emoji: '📺', badge: 'Series' };
  if (ctx.includes('software') || ctx.includes('tutorial') || ctx.includes('doc')) return { artClass: 'art-doc', emoji: '💻', badge: 'Software' };
  if (ctx.includes('movie') || ctx.includes('1080p') || ctx.includes('imdb') || ctx.includes('3d')) return { artClass: 'art-movie', emoji: '🎬', badge: 'Movie' };
  return { artClass: 'art-folder', emoji: '📁', badge: 'Folder' };
}

function renderMediaBrowserList() {
  const listEl = document.getElementById('media-browser-list');
  if (!listEl) return;
  listEl.classList.toggle('grid-view', mediaBrowserView === 'grid');

  const query = (document.getElementById('media-browser-search')?.value || '').trim().toLowerCase();
  const filtered = query
    ? mediaBrowserItems.filter(it => it.name.toLowerCase().includes(query))
    : mediaBrowserItems;

  listEl.innerHTML = '';
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="empty-state"><p>No matching folders, games, or videos in this directory.</p></div>';
    return;
  }

  filtered.forEach((item) => {
    const meta = getItemVisualMeta(item);

    if (mediaBrowserView === 'grid') {
      const card = document.createElement('div');
      card.className = 'media-poster-card';

      const art = document.createElement('div');
      art.className = `media-poster-art ${meta.artClass}`;
      const thumb = item.thumbnailUrl || (item.isVideo ? mediaBrowserFolderCover : null);
      if (thumb) {
        const img = document.createElement('img');
        img.src = thumb;
        img.alt = item.name;
        img.onerror = () => {
          img.remove();
          const em = document.createElement('span');
          em.className = 'media-poster-emoji';
          em.innerText = meta.emoji;
          art.appendChild(em);
        };
        art.appendChild(img);
      } else {
        const em = document.createElement('span');
        em.className = 'media-poster-emoji';
        em.innerText = meta.emoji;
        art.appendChild(em);
      }

      const badge = document.createElement('span');
      badge.className = 'media-poster-badge';
      badge.innerText = meta.badge;
      art.appendChild(badge);

      if (!item.isDir && item.size > 0) {
        const sizePill = document.createElement('span');
        sizePill.className = 'media-poster-size';
        sizePill.innerText = formatFileSize(item.size);
        art.appendChild(sizePill);
      }

      if (item.isDir) {
        art.addEventListener('click', () => loadMediaBrowserDir(item.relPath));
      } else if (item.isVideo) {
        art.addEventListener('click', async () => {
          const res = await ipcRenderer.invoke('open-in-media-player', { profile: mediaBrowserProfile, relPath: item.relPath });
          if (res && res.success) showToast('Playing Video', `Launching ${res.player}: ${item.name}`, 'success');
          else showToast('Playback Failed', (res && res.error) || 'Could not open file.', 'error');
        });
      }

      const body = document.createElement('div');
      body.className = 'media-poster-body';

      const title = document.createElement('div');
      title.className = 'media-poster-title';
      title.innerText = item.name;
      title.title = item.name;

      const actions = document.createElement('div');
      actions.className = 'media-poster-actions';

      if (item.isDir) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-secondary';
        openBtn.innerText = 'Open →';
        openBtn.addEventListener('click', () => loadMediaBrowserDir(item.relPath));
        actions.appendChild(openBtn);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-primary';
        dlBtn.innerText = '⬇ Save';
        dlBtn.title = 'Download this folder to PC (4-stream BDIX speed)';
        dlBtn.addEventListener('click', () => triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name));
        actions.appendChild(dlBtn);
      } else if (item.isVideo) {
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'btn btn-play-media';
        playBtn.innerText = '▶ Play';
        playBtn.addEventListener('click', async () => {
          const res = await ipcRenderer.invoke('open-in-media-player', { profile: mediaBrowserProfile, relPath: item.relPath });
          if (res && res.success) showToast('Playing Video', `Launching ${res.player}: ${item.name}`, 'success');
          else showToast('Playback Failed', (res && res.error) || 'Could not open file.', 'error');
        });
        actions.appendChild(playBtn);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-secondary';
        dlBtn.innerText = '⬇';
        dlBtn.style.flex = '0 0 auto';
        dlBtn.title = 'Download video to PC';
        dlBtn.addEventListener('click', () => triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name));
        actions.appendChild(dlBtn);
      } else if (item.isArchive) {
        const extBtn = document.createElement('button');
        extBtn.type = 'button';
        extBtn.className = 'btn btn-primary';
        extBtn.innerText = '📦 Extract';
        extBtn.title = 'Extract directly to a local PC folder via 7-Zip / WinRAR';
        extBtn.addEventListener('click', () => triggerExtractArchiveToPc(mediaBrowserProfile, item.relPath, item.name));
        actions.appendChild(extBtn);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-secondary';
        dlBtn.innerText = '⬇';
        dlBtn.style.flex = '0 0 auto';
        dlBtn.title = 'Download archive to PC';
        dlBtn.addEventListener('click', () => triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name));
        actions.appendChild(dlBtn);
      } else {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'btn btn-secondary';
        openBtn.innerText = 'Open';
        openBtn.addEventListener('click', async () => {
          const res = await ipcRenderer.invoke('open-in-media-player', { profile: mediaBrowserProfile, relPath: item.relPath });
          if (!res || !res.success) showToast('Open Failed', (res && res.error) || 'Could not open file.', 'error');
        });
        actions.appendChild(openBtn);

        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn btn-primary';
        dlBtn.innerText = '⬇ Save';
        dlBtn.addEventListener('click', () => triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name));
        actions.appendChild(dlBtn);
      }

      body.appendChild(title);
      body.appendChild(actions);
      card.appendChild(art);
      card.appendChild(body);
      listEl.appendChild(card);
      return;
    }

    // Compact List View
    const row = document.createElement('div');
    row.className = `media-item-row ${item.isDir ? 'folder' : 'file'}`;

    const left = document.createElement('div');
    left.className = 'media-item-left';

    const icon = document.createElement('span');
    icon.className = 'media-item-icon';
    icon.innerText = meta.emoji;

    const name = document.createElement('span');
    name.className = 'media-item-name';
    name.innerText = item.name;
    name.title = item.name;

    left.appendChild(icon);
    left.appendChild(name);
    row.appendChild(left);

    const right = document.createElement('div');
    right.className = 'media-item-right';

    if (item.isDir) {
      row.addEventListener('click', () => loadMediaBrowserDir(item.relPath));
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-secondary btn-compact';
      dlBtn.innerText = '⬇ Save';
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name);
      });
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary btn-compact';
      openBtn.innerText = 'Open →';
      right.appendChild(dlBtn);
      right.appendChild(openBtn);
    } else {
      if (item.size > 0) {
        const sizeEl = document.createElement('span');
        sizeEl.className = 'media-item-size';
        sizeEl.innerText = formatFileSize(item.size);
        right.appendChild(sizeEl);
      }

      if (item.isArchive) {
        const extBtn = document.createElement('button');
        extBtn.type = 'button';
        extBtn.className = 'btn btn-primary btn-compact';
        extBtn.innerText = '📦 Extract';
        extBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          triggerExtractArchiveToPc(mediaBrowserProfile, item.relPath, item.name);
        });
        right.appendChild(extBtn);
      }

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = item.isVideo ? 'btn btn-play-media btn-compact' : 'btn btn-secondary btn-compact';
      playBtn.innerText = item.isVideo ? '▶ Play' : 'Open';
      playBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const res = await ipcRenderer.invoke('open-in-media-player', {
          profile: mediaBrowserProfile,
          relPath: item.relPath
        });
        if (res && res.success) {
          showToast('Playing Video', `Launching ${res.player}: ${item.name}`, 'success');
        } else {
          showToast('Playback Failed', (res && res.error) || 'Could not open file.', 'error');
        }
      });
      right.appendChild(playBtn);

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-secondary btn-compact';
      dlBtn.innerText = '⬇';
      dlBtn.title = 'Download to PC';
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        triggerDownloadToPc(mediaBrowserProfile, item.relPath, item.name);
      });
      right.appendChild(dlBtn);
    }

    row.appendChild(right);
    listEl.appendChild(row);
  });
}

// Poll live streaming speed stats for mounted drives
async function pollLiveMountStats() {
  const mountedBadges = document.querySelectorAll('.status-badge.mounted');
  if (mountedBadges.length === 0) return;

  try {
    const allStats = await ipcRenderer.invoke('get-all-mount-stats');
    if (!allStats || typeof allStats !== 'object') return;
    for (const [profile, stat] of Object.entries(allStats)) {
      const badge = document.getElementById(`speed-badge-${profile}`);
      if (!badge) continue;
      const speedText = formatTransferSpeed(stat.speed);
      if (speedText) {
        badge.innerText = `⚡ ${speedText}`;
        badge.classList.add('active');
      } else {
        badge.classList.remove('active');
        badge.innerText = '';
      }
    }
  } catch (e) {}
}

// =========================================================
// Steam x Netflix Movies & Series / Games Hub Controller
// =========================================================
const hubState = {
  movies: { loaded: false, sources: [], activeSource: null, items: [], selected: null, selectedInspect: null, lastDownloadedDir: null },
  games: { loaded: false, sources: [], activeSource: null, items: [], selected: null, selectedInspect: null, lastDownloadedDir: null }
};
let activeDownloadHub = null;

async function refreshSidebarDiskSpace() {
  try {
    const info = await ipcRenderer.invoke('get-free-disk-space');
    const el = document.getElementById('sidebar-disk-space');
    if (el && info && info.freeGB) {
      el.innerText = `Free (${info.drive}): ${info.freeGB} GB`;
    }
  } catch (e) {}
}

function initMediaAndGamesHubs() {
  const defaultSave = originalSettings['prefkey018-default-download-path'] || '';

  ['movies', 'games'].forEach((hub) => {
    const searchEl = document.getElementById(`${hub}-search-input`);
    if (searchEl) {
      searchEl.addEventListener('input', () => renderHubGrid(hub));
    }

    const saveInput = document.getElementById(`${hub}-save-path`);
    if (saveInput && !saveInput.value && defaultSave) {
      saveInput.value = defaultSave;
    }

    const btnChange = document.getElementById(`btn-${hub}-change-folder`);
    if (btnChange) {
      btnChange.addEventListener('click', async () => {
        const picked = await ipcRenderer.invoke('browse-folder', saveInput?.value || '');
        if (picked && saveInput) {
          saveInput.value = picked;
          await ipcRenderer.invoke('set-setting', { key: 'prefkey018-default-download-path', val: picked });
          originalSettings['prefkey018-default-download-path'] = picked;
          refreshSidebarDiskSpace();
        }
      });
    }

    const btnCancel = document.getElementById(`btn-${hub}-cancel-dl`);
    if (btnCancel) {
      btnCancel.addEventListener('click', async () => {
        await ipcRenderer.invoke('cancel-hub-download');
        btnCancel.disabled = true;
        const st = document.getElementById(`${hub}-progress-status`);
        if (st) st.innerText = 'Canceled';
        showToast('Canceled', 'Download/unpack task stopped.', 'warning');
      });
    }

    const btnOpen = document.getElementById(`btn-${hub}-open-dl`);
    if (btnOpen) {
      btnOpen.addEventListener('click', () => {
        const dir = hubState[hub].lastDownloadedDir;
        if (dir) ipcRenderer.invoke('open-local-path', dir);
      });
    }
  });

  // Movies: Stream Now (VLC/MPV) + Hero Play + Download
  const streamSelectedMovie = async () => {
    const st = hubState.movies;
    let item = st.selected;
    if (!item) {
      // Hero button pressed before any card was clicked — use the featured (first) title
      item = st.items && st.items[0];
      if (!item) {
        showToast('Nothing to Stream', 'No titles loaded from this source yet.', 'warning');
        return;
      }
      st.selected = item;
      selectHubItem('movies', item); // populate the inspector in the background
    }

    const fileSelect = document.getElementById('movies-file-select');
    let targetUrl = (fileSelect && fileSelect.value) ? fileSelect.value : '';
    if (!targetUrl) {
      // Resolve the first playable video, waiting for folder inspection when needed
      let info = st.selectedInspect;
      if (item.isDir && (!info || !info.success)) {
        info = await ipcRenderer.invoke('inspect-catalog-folder', item.url);
        if (st.selected === item) st.selectedInspect = info;
      }
      if (item.isDir) {
        if (info && info.success && info.videos && info.videos.length > 0) {
          targetUrl = info.videos[0].url;
        }
      } else {
        targetUrl = item.url;
      }
    }
    if (!targetUrl) {
      showToast('No Playable Video', 'No video file was found inside this folder.', 'warning');
      return;
    }

    const skipSsl = !!(st.selectedInspect?.skipSsl || st.selected.skipSsl);
    const res = await ipcRenderer.invoke('stream-direct-url', { url: targetUrl, skipSsl });
    if (res && res.success) {
      showToast('Streaming Now', `Playing "${st.selected.cleanTitle}" in ${res.player}`, 'success');
    } else {
      showToast('Stream Error', (res && res.error) || 'Could not launch media player.', 'error');
    }
  };

  document.getElementById('btn-movies-stream-now')?.addEventListener('click', streamSelectedMovie);
  document.getElementById('btn-movies-hero-play')?.addEventListener('click', streamSelectedMovie);
  document.getElementById('btn-movies-download')?.addEventListener('click', () => triggerHubDownload('movies', false));

  // Games: Download & Unpack + Run Setup
  document.getElementById('btn-games-download-unpack')?.addEventListener('click', () => triggerHubDownload('games', true));
  document.getElementById('btn-games-run-setup')?.addEventListener('click', async () => {
    const dir = hubState.games.lastDownloadedDir;
    if (!dir) return;
    const res = await ipcRenderer.invoke('run-downloaded-setup', dir);
    if (res && res.success) {
      showToast('Launching Setup', res.launched, 'success');
    } else {
      showToast('Setup Not Found', (res && res.error) || 'Open folder to inspect extracted files.', 'warning');
    }
  });

  // Live Hub Download & Unpack Progress
  ipcRenderer.on('hub-download-progress', (event, { phase, text }) => {
    if (!activeDownloadHub) return;
    const fill = document.getElementById(`${activeDownloadHub}-progress-fill`);
    const status = document.getElementById(`${activeDownloadHub}-progress-status`);
    if (status && text) status.innerText = text;
    if (fill && text) {
      const pctMatch = text.match(/(\d{1,3})%/);
      if (pctMatch) fill.style.width = `${Math.min(100, parseInt(pctMatch[1], 10))}%`;
      else if (phase === 'unpacking') fill.style.width = '92%';
    }
  });
}

async function ensureHubLoaded(hub) {
  const state = hubState[hub];
  const saveInput = document.getElementById(`${hub}-save-path`);
  if (saveInput && !saveInput.value && originalSettings['prefkey018-default-download-path']) {
    saveInput.value = originalSettings['prefkey018-default-download-path'];
  }
  if (state.loaded && state.sources.length > 0) return;

  state.sources = await ipcRenderer.invoke('get-catalog-sources', hub);
  state.loaded = true;
  renderHubSourcePills(hub);

  if (state.sources.length > 0) {
    await loadHubSource(hub, state.sources[0]);
  } else {
    const grid = document.getElementById(`${hub}-poster-grid`);
    if (grid) grid.innerHTML = '<div class="empty-state"><p>No FTP sources configured. Click <strong>⚡ One-Click FTP</strong> on Dashboard to scan your ISP.</p></div>';
  }
}

function renderHubSourcePills(hub) {
  const pillsEl = document.getElementById(`${hub}-source-pills`);
  if (!pillsEl) return;
  const state = hubState[hub];
  pillsEl.innerHTML = '';

  state.sources.forEach((src, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `hub-source-pill ${idx === 0 ? 'active' : ''}`;
    btn.innerText = src.name;
    btn.title = `${src.group} — ${src.url}`;
    btn.addEventListener('click', () => {
      pillsEl.querySelectorAll('.hub-source-pill').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      loadHubSource(hub, src);
    });
    pillsEl.appendChild(btn);
  });
}

async function loadHubSource(hub, source, customUrl = null, noUnwrap = false) {
  const state = hubState[hub];
  state.activeSource = source;
  const targetUrl = customUrl || source.url;
  const grid = document.getElementById(`${hub}-poster-grid`);
  const subBar = document.getElementById(`${hub}-subgroups-bar`);

  if (grid) grid.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>Scanning FTP directory...</span></div>';

  const res = await ipcRenderer.invoke('browse-catalog-source', { url: targetUrl, options: { noUnwrap } });
  if (!res || !res.success) {
    state.items = [];
    if (grid) {
      grid.innerHTML = `<div class="empty-state"><h3>Source Unreachable</h3><p>${(res && res.error) || 'Could not reach this FTP server on your current ISP.'}</p></div>`;
    }
    updateHubCount(hub, 0);
    return;
  }

  // Render Year / Subgroup chips if detected (e.g. (2026), (2025), (1995))
  if (subBar && !customUrl) {
    if (res.subGroups && res.subGroups.length > 0) {
      subBar.style.display = 'flex';
      subBar.innerHTML = '';
      res.subGroups.slice(0, 24).forEach((grp) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'hub-year-chip';
        chip.innerText = grp.name;
        chip.addEventListener('click', () => {
          subBar.querySelectorAll('.hub-year-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          loadHubSource(hub, source, grp.url, true);
        });
        subBar.appendChild(chip);
      });
    } else {
      subBar.style.display = 'none';
      subBar.innerHTML = '';
    }
  }

  state.items = (res.items || []).map(item => ({ ...item, sourceName: source.name, skipSsl: !!res.skipSsl }));
  renderHubGrid(hub);

  // Populate Movies Hero Spotlight with first item
  if (hub === 'movies' && state.items.length > 0) {
    const hero = document.getElementById('movies-hero-banner');
    if (hero) {
      hero.style.display = 'flex';
      const first = state.items[0];
      document.getElementById('movies-hero-title').innerText = first.cleanTitle || first.name;
      document.getElementById('movies-hero-meta').innerText = [first.year, first.quality, first.sizeText, source.name].filter(Boolean).join(' • ');
    }
  }
}

function updateHubCount(hub, count) {
  const el = document.getElementById(`${hub}-count-badge`);
  if (el) el.innerText = hub === 'games' ? `${count} games` : `${count} titles`;
}

function renderHubGrid(hub) {
  const state = hubState[hub];
  const grid = document.getElementById(`${hub}-poster-grid`);
  if (!grid) return;

  const query = (document.getElementById(`${hub}-search-input`)?.value || '').trim().toLowerCase();
  const filtered = query
    ? state.items.filter(it =>
        (it.cleanTitle || '').toLowerCase().includes(query) ||
        (it.name || '').toLowerCase().includes(query) ||
        (it.year || '').includes(query) ||
        (it.quality || '').toLowerCase().includes(query)
      )
    : state.items;

  updateHubCount(hub, filtered.length);
  grid.innerHTML = '';

  if (filtered.length === 0) {
    grid.innerHTML = '<div class="empty-state"><p>No matching titles found. Try another search or switch FTP source above.</p></div>';
    return;
  }

  // Lazy-load folder posters (e.g. a_AL_.jpg) only as cards scroll into view
  const observer = new IntersectionObserver((entries, obs) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const cardEl = entry.target;
      obs.unobserve(cardEl);
      const url = cardEl.dataset.folderUrl;
      if (!url) return;
      ipcRenderer.invoke('inspect-catalog-folder', url).then((info) => {
        if (!info || !info.success) return;
        if (info.posterUrl) {
          const frame = cardEl.querySelector('.poster-frame');
          if (frame && !frame.querySelector('img')) {
            const img = document.createElement('img');
            img.src = info.posterUrl;
            img.alt = cardEl.dataset.title || '';
            img.loading = 'lazy';
            img.onerror = () => img.remove();
            const mono = frame.querySelector('.poster-monogram');
            if (mono) mono.style.display = 'none';
            frame.insertBefore(img, frame.firstChild);
          }
          // Also update hero backdrop if this is the first movie
          if (hub === 'movies' && state.items[0] && state.items[0].url === url) {
            const bd = document.getElementById('movies-hero-backdrop');
            if (bd) bd.style.backgroundImage = `url("${info.posterUrl}")`;
          }
        }
        if (info.primarySize) {
          const sub = cardEl.querySelector('.poster-card-sub');
          if (sub && !sub.innerText.includes(info.primarySize)) {
            sub.innerText = sub.innerText ? `${sub.innerText} • ${info.primarySize}` : info.primarySize;
          }
        }
      }).catch(() => {});
    });
  }, { rootMargin: '180px' });

  filtered.slice(0, 200).forEach((item) => {
    const card = document.createElement('div');
    card.className = 'poster-card-v2';
    card.dataset.folderUrl = item.isDir ? item.url : '';
    card.dataset.title = item.cleanTitle || item.name;

    const frame = document.createElement('div');
    frame.className = 'poster-frame';

    const mono = document.createElement('span');
    mono.className = 'poster-monogram';
    mono.innerText = (item.cleanTitle || item.name || '?').charAt(0).toUpperCase();
    frame.appendChild(mono);

    // Netflix-style hover overlay with play glyph
    const overlay = document.createElement('div');
    overlay.className = 'poster-hover-overlay';
    overlay.innerHTML = '<span class="poster-hover-play">▶</span>';
    frame.appendChild(overlay);

    const badgeText = item.quality || item.year || (hub === 'games' ? 'PC' : 'HD');
    if (badgeText) {
      const badge = document.createElement('span');
      badge.className = 'poster-corner-badge';
      badge.innerText = badgeText.split(' ')[0];
      frame.appendChild(badge);
    }

    const title = document.createElement('div');
    title.className = 'poster-card-title';
    title.innerText = item.cleanTitle || item.name;
    title.title = item.name;

    const sub = document.createElement('div');
    sub.className = 'poster-card-sub';
    sub.innerText = [item.year, item.sizeText || item.sourceName].filter(Boolean).join(' • ');

    card.appendChild(frame);
    card.appendChild(title);
    card.appendChild(sub);

    card.addEventListener('click', () => {
      grid.querySelectorAll('.poster-card-v2.selected').forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      selectHubItem(hub, item);
    });

    grid.appendChild(card);
    if (item.isDir) observer.observe(card);
  });
}

async function selectHubItem(hub, item) {
  const state = hubState[hub];
  state.selected = item;
  state.selectedInspect = null;

  document.getElementById(`${hub}-inspector-empty`).style.display = 'none';
  document.getElementById(`${hub}-inspector-detail`).style.display = 'flex';

  document.getElementById(`${hub}-selected-title`).innerText = item.cleanTitle || item.name;
  document.getElementById(`${hub}-selected-tags`).innerText = [item.year, item.quality, item.sourceName].filter(Boolean).join(' • ');
  document.getElementById(`${hub}-selected-size`).innerText = item.sizeText ? `Size: ${item.sizeText}` : 'Inspecting folder...';

  if (hub === 'movies') {
    const filesSection = document.getElementById('movies-files-section');
    const fileSelect = document.getElementById('movies-file-select');
    if (filesSection) filesSection.style.display = 'none';
    if (fileSelect) fileSelect.replaceChildren();
  }

  const thumb = document.getElementById(`${hub}-selected-thumb`);
  thumb.innerHTML = hub === 'games' ? '🎮' : '🎬';

  if (item.isDir) {
    const info = await ipcRenderer.invoke('inspect-catalog-folder', item.url);
    if (state.selected !== item) return; // user clicked another card
    state.selectedInspect = info;

    if (info && info.success) {
      if (info.posterUrl) {
        thumb.innerHTML = `<img src="${info.posterUrl}" alt="${item.cleanTitle}">`;
      }
      const sizeEl = document.getElementById(`${hub}-selected-size`);
      if (hub === 'movies') {
        if (info.videos.length > 1) {
          sizeEl.innerText = `${info.videos.length} episodes${info.primarySize ? ` • ~${info.primarySize} / ep` : ''}`;
        } else if (info.primarySize) {
          sizeEl.innerText = `Size: ${info.primarySize}`;
        } else {
          sizeEl.innerText = `${info.videos.length + info.archives.length + info.otherFiles.length} file(s)`;
        }
      } else if (info.primarySize) {
        sizeEl.innerText = `Size: ${info.primarySize}`;
      } else {
        sizeEl.innerText = `${info.videos.length + info.archives.length + info.otherFiles.length} file(s)`;
      }

      if (hub === 'movies') {
        const filesSection = document.getElementById('movies-files-section');
        const fileSelect = document.getElementById('movies-file-select');
        if (info.videos && info.videos.length > 0) {
          filesSection.style.display = 'block';
          fileSelect.innerHTML = '';
          info.videos.forEach((v) => {
            const opt = document.createElement('option');
            opt.value = v.url;
            opt.innerText = v.sizeText ? `${v.name} (${v.sizeText})` : v.name;
            fileSelect.appendChild(opt);
          });
        } else {
          filesSection.style.display = 'none';
        }
      } else if (hub === 'games') {
        const desc = document.getElementById('games-selected-desc');
        if (desc) {
          desc.innerText = info.hasMultiPartRar
            ? `Multi-part RAR archive (${info.archives.length} parts). Download & Unpack will pull all parts at 4-stream BDIX speed and auto-extract.`
            : (info.archives.length > 0
              ? `Archive package (${info.archives.length} file(s)). Ready for Download & Unpack.`
              : `Direct folder (${info.otherFiles.length + info.subFolders.length} items). Ready to download.`);
        }
      }
    }
  }
}

async function triggerHubDownload(hub, unpack) {
  const state = hubState[hub];
  if (!state.selected) return;

  const saveInput = document.getElementById(`${hub}-save-path`);
  let destFolder = (saveInput?.value || '').trim();
  if (!destFolder) {
    destFolder = await ipcRenderer.invoke('browse-folder');
    if (!destFolder) return;
    if (saveInput) saveInput.value = destFolder;
  }

  activeDownloadHub = hub;
  const fill = document.getElementById(`${hub}-progress-fill`);
  const status = document.getElementById(`${hub}-progress-status`);
  const btnCancel = document.getElementById(`btn-${hub}-cancel-dl`);
  const btnOpen = document.getElementById(`btn-${hub}-open-dl`);
  const btnSetup = document.getElementById(`btn-${hub}-run-setup`);

  if (fill) fill.style.width = '6%';
  if (status) status.innerText = 'Starting 4-stream download...';
  if (btnCancel) btnCancel.disabled = false;

  const deleteArchives = hub === 'games' ? !!document.getElementById('chk-games-delete-rars')?.checked : false;
  const fileSelect = hub === 'movies' ? document.getElementById('movies-file-select') : null;
  let useSingleFile = !unpack && ((fileSelect && fileSelect.value) || (!state.selected.isDir && /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv|flv|mpg|mpeg)$/i.test(state.selected.url || '')));

  // Movie/series actions are always scoped to a single video file. Never send
  // a directory URL to the downloader from this screen: series folders can be huge.
  if (hub === 'movies' && !useSingleFile) {
    const info = state.selectedInspect;
    if (info && info.success && Array.isArray(info.videos) && info.videos.length === 1) {
      const onlyVideo = info.videos[0];
      if (fileSelect) fileSelect.value = onlyVideo.url;
      useSingleFile = !!fileSelect?.value;
    }
    if (!useSingleFile) {
      activeDownloadHub = null;
      if (fill) fill.style.width = '0%';
      if (status) status.innerText = 'Choose a video file or episode first.';
      if (btnCancel) btnCancel.disabled = true;
      showToast('Choose a video', 'Select one file under FILES / EPISODES. Folder downloads are disabled here.', 'warning');
      return;
    }
  }

  // Game downloads need the complete selected package to preserve installers,
  // data files, and multi-part archives. Reject an uninspected empty selection.
  if (hub === 'games' && state.selected.isDir && (!state.selectedInspect || !state.selectedInspect.success)) {
    activeDownloadHub = null;
    if (fill) fill.style.width = '0%';
    if (status) status.innerText = 'Could not inspect this game folder.';
    if (btnCancel) btnCancel.disabled = true;
    showToast('Game folder unavailable', 'Wait for the folder details to load, then try again.', 'warning');
    return;
  }

  const res = await ipcRenderer.invoke('start-hub-download', {
    url: useSingleFile ? (fileSelect?.value || state.selected.url) : state.selected.url,
    isDir: !useSingleFile && !!state.selected.isDir,
    title: state.selected.cleanTitle || state.selected.name,
    destFolder,
    unpack,
    deleteArchives,
    skipSsl: !!(state.selectedInspect?.skipSsl || state.selected.skipSsl)
  });

  activeDownloadHub = null;
  if (btnCancel) btnCancel.disabled = true;

  if (res && res.success) {
    state.lastDownloadedDir = res.destination;
    if (fill) fill.style.width = '100%';
    if (status) status.innerText = res.warning || 'Complete! Ready.';
    if (btnOpen) btnOpen.disabled = false;
    if (btnSetup) btnSetup.disabled = false;
    showToast('Complete', res.warning || `Saved to ${res.destination}`, res.warning ? 'warning' : 'success');
    refreshSidebarDiskSpace();
  } else {
    if (status) status.innerText = (res && res.error) || 'Download failed.';
    showToast('Download Failed', (res && res.error) || 'Could not complete download.', 'error');
  }
}
