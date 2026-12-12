const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { spawn, spawnSync } = require('child_process');
const chokidar = require('chokidar');
const Store = require('electron-store').default;

// Built-in categorized catalog of popular BDIX / HTTP-FTP servers for One-Click FTP
const BDIX_FTP_CATALOG = [
  // Sam Online / DhakaFlix (Direct Categories)
  { id: 'sam-english-movies', name: 'English Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.7/DHAKA-FLIX-7/English%20Movies/' },
  { id: 'sam-english-1080p', name: 'English Movies (1080p)', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/' },
  { id: 'sam-imdb-top250', name: 'IMDb Top-250 Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/IMDb%20Top-250%20Movies/' },
  { id: 'sam-hindi-movies', name: 'Hindi Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/Hindi%20Movies/' },
  { id: 'sam-south-dubbed', name: 'South-Movie Hindi Dubbed', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/SOUTH%20INDIAN%20MOVIES/Hindi%20Dubbed/' },
  { id: 'sam-south-movies', name: 'South Indian Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/SOUTH%20INDIAN%20MOVIES/South%20Movies/' },
  { id: 'sam-foreign-movies', name: 'Foreign Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.7/DHAKA-FLIX-7/Foreign%20Language%20Movies/' },
  { id: 'sam-kolkata-bangla', name: 'Kolkata Bangla Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.7/DHAKA-FLIX-7/Kolkata%20Bangla%20Movies/' },
  { id: 'sam-satyajit-ray', name: 'Satyajit Ray Films', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.7/DHAKA-FLIX-7/Kolkata%20Bangla%20Movies/Satyajit%20Ray%20Films/' },
  { id: 'sam-tv-web-series', name: 'TV & WEB Series', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.12/DHAKA-FLIX-12/TV-WEB-Series/' },
  { id: 'sam-korean-series', name: 'Korean TV & WEB Series', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/KOREAN%20TV%20%26%20WEB%20Series/' },
  { id: 'sam-cartoon-anime', name: 'Cartoon & Anime TV Series', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.10/DHAKA-FLIX-10/Anime%20%26%20Cartoon%20TV%20Series/' },
  { id: 'sam-animation-movies', name: 'Animation Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/Animation%20Movies/' },
  { id: 'sam-animation-1080p', name: 'Animation Movies (1080p)', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.14/DHAKA-FLIX-14/Animation%20Movies%20%281080p%29/' },
  { id: 'sam-3d-movies', name: '3D Movies', group: 'Sam Online (DhakaFlix)', url: 'http://172.16.50.7/DHAKA-FLIX-7/3D%20Movies/' },

  // FTPBD (Business Network)
  { id: 'ftpbd-tv-series', name: 'English & Foreign TV Series', group: 'FTPBD', url: 'https://server4.ftpbd.net/FTP-4/English-Foreign-TV-Series/' },
  { id: 'ftpbd-ftp4', name: 'FTP-4 (All Series)', group: 'FTPBD', url: 'https://server4.ftpbd.net/FTP-4/' },
  { id: 'ftpbd-ftp2', name: 'FTP-2 (English & Foreign Movies)', group: 'FTPBD', url: 'http://server2.ftpbd.net/FTP-2/' },
  { id: 'ftpbd-ftp3', name: 'FTP-3 (Hindi, Bangla & South)', group: 'FTPBD', url: 'http://server3.ftpbd.net/FTP-3/' },
  { id: 'ftpbd-ftp5', name: 'FTP-5 (Anime, Games & Software)', group: 'FTPBD', url: 'http://server5.ftpbd.net/FTP-5/' },

  // Circle FTP (common ISP endpoints; availability varies by ISP/peering)
  { id: 'circleftp-main', name: 'Circle FTP (Main)', group: 'Circle FTP', url: 'http://circleftp.net/' },
  { id: 'circleftp-ftp2', name: 'Circle FTP 2 (Files)', group: 'Circle FTP', url: 'http://ftp2.circleftp.net/' },
  { id: 'circleftp-ftp', name: 'Circle FTP (ftp)', group: 'Circle FTP', url: 'http://ftp.circleftp.net/' },
  { id: 'circleftp-index', name: 'Circle FTP Index', group: 'Circle FTP', url: 'http://index.circleftp.net/' },
  { id: 'circleftp-index1', name: 'Circle FTP File Node 1', group: 'Circle FTP', url: 'http://index1.circleftp.net/' },
  { id: 'circleftp-emby', name: 'Circle FTP Emby/Media', group: 'Circle FTP', url: 'http://new.circleftp.net/' },
  { id: 'circleftp-local', name: 'Circle FTP Local Node (15.1.1.1)', group: 'Circle FTP', url: 'http://15.1.1.1/' },

  // Other BDIX Servers
  { id: 'icc-ftp', name: 'ICC FTP Server', group: 'Other BDIX', url: 'http://10.16.100.244/' },
  { id: 'discovery-cds1', name: 'Discovery FTP (CDS1)', group: 'Other BDIX', url: 'http://cds1.discoveryftp.net/' },
  { id: 'discovery-cds2', name: 'Discovery FTP (CDS2)', group: 'Other BDIX', url: 'http://cds2.discoveryftp.net/' },
  { id: 'crazyctg-ftp', name: 'CrazyCTG FTP', group: 'Other BDIX', url: 'http://10.100.100.10/' }
];

// Helper to get binary path
function getBinPath(binaryName) {
  const isPackaged = app.isPackaged;
  if (!isPackaged) {
    return path.join(__dirname, 'bin', binaryName);
  } else {
    return path.join(process.resourcesPath, 'bin', binaryName);
  }
}

const ProfileStatus = {
  CREATED: 'CREATED',
  DELETED: 'DELETED',
  DISCONNECTED: 'DISCONNECTED',
  MOUNTED: 'MOUNTED',
  MOUNTING: 'MOUNTING',
  UNMOUNTING: 'UNMOUNTING',
  WATCHED: 'WATCHED',
  SYNCING: 'SYNCING',
  BUSSY: 'SYNCING',
  ERROR: 'ERROR'
};

const PrefsFields = {
  PREFKEY_RCONFIG_FILE_PATH: 'prefkey001-rconfig-file-path',
  PREFKEY_RCONFIG_PASSWORD: 'prefkey0011-rconfig-password',
  PREFKEY_BASE_MOUNT_PATH: 'prefkey002-base-mount-path',
  PREFKEY_IGNORE_PATTERNS: 'prefkey003-ignore-patterns',
  PREFKEY_EXTERNAL_TERMINAL: 'prefkey004-external-terminal',
  PREFKEY_EXTERNAL_FILE_BROWSER: 'prefkey005-external-file-browser',
  PREFKEY_AUTOSYNC: 'prefkey006-autosync',
  PREFKEY_RC_LIST_REMOTES: 'prefkey0061-list-remotes',
  PREFKEY_RC_CREATE_DIR: 'prefkey007-rclone-copy',
  PREFKEY_RC_DELETE_DIR: 'prefkey008-rclone-purge',
  PREFKEY_RC_DELETE_FILE: 'prefkey009-rclone-delete',
  PREFKEY_RC_MOUNT: 'prefkey010-rclone-mount',
  PREFKEY_RC_SYNC: 'prefkey011-rclone-sync',
  PREFKEY_RC_CHECK: 'prefkey0111-rclone-check',
  PREFKEY_RC_COPYTO: 'prefkey0112-rclone-copyto',
  PREFKEY_RC_ADD_CONFIG: 'prefkey0113-rclone-config',
  PREFKEY_RC_DELETE_CONFIG: 'prefkey0114-rclone-delete',
  PREFKEY_RC_RECONNECT: 'prefkey0115-rclone-reconnect',
  HIDDENKEY_PROFILE_REGISTRY: 'hiddenkey012-profile-registry',
  HIDDENKEY_PROFILE_OPTIONS: 'hiddenkey013-profile-options',
  HIDDENKEY_CUSTOM_FTP_SERVERS: 'hiddenkey014-custom-ftp-servers',
  PREFKEY_DEBUG_MODE: 'prefkey013-debug-mode',
  PREFKEY_CHECK_INTERVAL: 'prefkey0051-check-interval',
  PREFKEY_RUN_AT_STARTUP: 'prefkey0052-run-at-startup',
  PREFKEY_ALWAYS_MOUNT: 'prefkey017-always-mount',
  PREFKEY_EXPLORER_NAV_PANE: 'prefkey014-explorer-nav-pane',
  PREFKEY_PIN_QUICK_ACCESS: 'prefkey015-pin-quick-access',
  PREFKEY_STREAMING_PRESET: 'prefkey016-streaming-preset'
};

const VIBE_NAV_CLSID = '{8A9D4E10-7C2B-4F31-9E15-52A9F8C4B001}';

class RcloneHelper {
  constructor() {
    this._monitors = {}; // active chokidar watchers
    this._activeMounts = {}; // active mount child processes
    this._mountRcPorts = {}; // local RC API ports per mounted profile for live stats
    this._nextRcPort = 55720;
    this._configMonitor = null;
    this.logs = {}; // In-memory logs per profile
    this.providersCache = null;
    this.providersPromise = null;
    
    // Initialize electron-store inside constructor when app is ready
    this.store = new Store();

    const oldTypoDir = path.join(app.getPath('home'), 'rclonemenager');
    const oldTypoConfigPath = path.join(oldTypoDir, 'rclone.conf');
    const oldRingDir = path.join(app.getPath('home'), 'ring');
    const oldRingConfigPath = path.join(oldRingDir, 'rclone.conf');
    const oldTapnetDir = path.join(app.getPath('home'), 'tapnet');
    const oldTapnetConfigPath = path.join(oldTapnetDir, 'rclone.conf');
    const targetDir = path.join(app.getPath('home'), 'vibe');
    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
    } catch (e) {
      console.error('Failed to create target directory:', e);
    }

    const targetConfigPath = path.join(targetDir, 'rclone.conf');
    const existingConfigPath = this.store.get(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    const existingMountPath = this.store.get(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const oldDefaultConfigPath = path.join(process.env.APPDATA || '', 'rclone', 'rclone.conf');

    // Migrate old config file if target doesn't exist yet and user hasn't set a custom path
    if (!fs.existsSync(targetConfigPath)) {
      const candidates = [oldTapnetConfigPath, oldRingConfigPath, oldTypoConfigPath, oldDefaultConfigPath];
      for (const src of candidates) {
        if (fs.existsSync(src)) {
          try {
            fs.copyFileSync(src, targetConfigPath);
            console.log(`Migrated configuration file from ${src} to ${targetConfigPath}`);
            break;
          } catch (e) {
            console.error(`Failed to migrate config file from ${src}:`, e);
          }
        }
      }
    }

    // Only set default paths if unset or migrating from previous default directories
    const legacyConfigs = [oldTypoConfigPath, oldRingConfigPath, oldTapnetConfigPath];
    const legacyDirs = [oldTypoDir, oldRingDir, oldTapnetDir];
    if (!existingConfigPath || legacyConfigs.includes(existingConfigPath)) {
      this.store.set(PrefsFields.PREFKEY_RCONFIG_FILE_PATH, targetConfigPath);
    }
    if (!existingMountPath || legacyDirs.includes(existingMountPath)) {
      this.store.set(PrefsFields.PREFKEY_BASE_MOUNT_PATH, targetDir);
    }

    const DEFAULTS = {
      [PrefsFields.PREFKEY_RCONFIG_FILE_PATH]: targetConfigPath,
      [PrefsFields.PREFKEY_RCONFIG_PASSWORD]: '',
      [PrefsFields.PREFKEY_BASE_MOUNT_PATH]: targetDir,
      [PrefsFields.PREFKEY_IGNORE_PATTERNS]: '\\.remmina\\.,~lock,\\.tmp,\\.log,\\.Trash-1000,\\.lock',
      [PrefsFields.PREFKEY_EXTERNAL_TERMINAL]: 'cmd.exe /k',
      [PrefsFields.PREFKEY_EXTERNAL_FILE_BROWSER]: 'explorer.exe',
      [PrefsFields.PREFKEY_AUTOSYNC]: true,
      [PrefsFields.PREFKEY_RC_LIST_REMOTES]: 'rclone listremotes',
      [PrefsFields.PREFKEY_RC_CREATE_DIR]: 'rclone copyto %source %profile:%destination',
      [PrefsFields.PREFKEY_RC_DELETE_DIR]: 'rclone purge %profile:%destination --ignore-errors',
      [PrefsFields.PREFKEY_RC_DELETE_FILE]: 'rclone deletefile %profile:%destination',
      [PrefsFields.PREFKEY_RC_MOUNT]: 'rclone mount %profile: %source --volname %profile --vfs-cache-mode writes --network-mode',
      [PrefsFields.PREFKEY_RC_SYNC]: 'rclone sync %profile: %source --create-empty-src-dirs',
      [PrefsFields.PREFKEY_RC_CHECK]: 'rclone check --size-only --one-way %profile: %destination',
      [PrefsFields.PREFKEY_RC_COPYTO]: 'rclone copyto %profile:%source %destination',
      [PrefsFields.PREFKEY_RC_ADD_CONFIG]: 'rclone config',
      [PrefsFields.PREFKEY_RC_DELETE_CONFIG]: 'rclone config delete %profile',
      [PrefsFields.PREFKEY_RC_RECONNECT]: 'rclone config reconnect %profile:',
      [PrefsFields.HIDDENKEY_PROFILE_REGISTRY]: '{}',
      [PrefsFields.HIDDENKEY_PROFILE_OPTIONS]: '{}',
      [PrefsFields.HIDDENKEY_CUSTOM_FTP_SERVERS]: '[]',
      [PrefsFields.PREFKEY_DEBUG_MODE]: false,
      [PrefsFields.PREFKEY_CHECK_INTERVAL]: 3,
      [PrefsFields.PREFKEY_RUN_AT_STARTUP]: false,
      [PrefsFields.PREFKEY_ALWAYS_MOUNT]: false,
      [PrefsFields.PREFKEY_EXPLORER_NAV_PANE]: true,
      [PrefsFields.PREFKEY_PIN_QUICK_ACCESS]: false,
      [PrefsFields.PREFKEY_STREAMING_PRESET]: true
    };

    // Ensure defaults are populated in store
    for (const [key, val] of Object.entries(DEFAULTS)) {
      if (this.store.get(key) === undefined) {
        this.store.set(key, val);
      }
    }

    // Migrate old defaults to new correct values
    const oldCreateDir = 'rclone copy %source %profile:%destination --create-empty-src-dirs';
    if (this.store.get(PrefsFields.PREFKEY_RC_CREATE_DIR) === oldCreateDir) {
      this.store.set(PrefsFields.PREFKEY_RC_CREATE_DIR, 'rclone copyto %source %profile:%destination');
    }
    const oldDeleteFile = 'rclone delete %profile:%destination --ignore-errors';
    if (this.store.get(PrefsFields.PREFKEY_RC_DELETE_FILE) === oldDeleteFile) {
      this.store.set(PrefsFields.PREFKEY_RC_DELETE_FILE, 'rclone deletefile %profile:%destination');
    }
  }

  getSetting(key) {
    return this.store.get(key);
  }

  setSetting(key, val) {
    this.store.set(key, val);
    if (key === PrefsFields.PREFKEY_RUN_AT_STARTUP) {
      app.setLoginItemSettings({
        openAtLogin: val,
        path: app.getPath('exe')
      });
    }
  }

  log(profile, message) {
    const timestamp = new Date().toLocaleTimeString();
    const logLine = `[${timestamp}] ${message}`;
    if (!this.logs[profile]) {
      this.logs[profile] = [];
    }
    this.logs[profile].push(logLine);
    if (this.logs[profile].length > 100) {
      this.logs[profile].shift();
    }
    if (this.getSetting(PrefsFields.PREFKEY_DEBUG_MODE)) {
      console.log(`[VIBE][${profile}] ${message}`);
    }
  }

  getLogs(profile) {
    return (this.logs[profile] || []).join('\n');
  }

  // Pre-flight check for WinFsp
  isWinFspInstalled() {
    const paths = [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'WinFsp'),
      path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'WinFsp')
    ];
    for (const p of paths) {
      if (fs.existsSync(p)) {
        return true;
      }
    }
    return false;
  }

  // Trigger WinFsp installation
  installWinFsp(callback) {
    const msiPath = getBinPath('winfsp.msi');
    this.log('System', `Launching WinFsp installer from ${msiPath}`);
    const child = spawn('msiexec.exe', ['/i', msiPath], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    if (callback) callback();
  }

  // Get Rclone version
  getRcVersion() {
    return new Promise((resolve) => {
      try {
        const rcloneExe = getBinPath('rclone.exe');
        const child = spawn(rcloneExe, ['version'], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdoutData = '';
        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        child.on('close', (code) => {
          if (code === 0) {
            resolve(stdoutData.split('\n')[0].trim());
          } else {
            resolve('Unknown');
          }
        });
        child.on('error', () => {
          resolve('Unknown');
        });
      } catch (e) {
        console.error(e);
        resolve('Unknown');
      }
    });
  }

  // Run command helper
  runCmd(cmdString, replacements = {}, env = {}) {
    const rcloneExe = getBinPath('rclone.exe');
    let cmdParts = cmdString.split(' ');
    
    if (cmdParts[0] === 'rclone') {
      cmdParts[0] = rcloneExe;
    }

    const configPath = this.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    const args = [];
    let skipNext = false;

    for (let i = 1; i < cmdParts.length; i++) {
      if (skipNext) {
        skipNext = false;
        continue;
      }

      let part = cmdParts[i];

      for (const [key, val] of Object.entries(replacements)) {
        part = part.replace(new RegExp(`%${key}`, 'g'), val);
      }

      if (part === '--password-command' && cmdParts[i+1] === '%pcmd') {
        skipNext = true;
        continue;
      }

      args.push(part);
    }

    if (configPath && fs.existsSync(configPath)) {
      const isConfigProviders = args.length >= 2 && args[0] === 'config' && args[1] === 'providers';
      if (!isConfigProviders) {
        args.push('--config', configPath);
      }
    }

    const profile = replacements.profile;
    if (profile) {
      const optionsRegistryStr = this.getSetting(PrefsFields.HIDDENKEY_PROFILE_OPTIONS) || '{}';
      let optionsRegistry = {};
      try {
        optionsRegistry = JSON.parse(optionsRegistryStr);
      } catch (e) {}
      if (optionsRegistry[profile] && optionsRegistry[profile].skipSsl) {
        args.push('--no-check-certificate');
      }
    }

    const processEnv = { ...process.env, ...env };
    const password = this.getSetting(PrefsFields.PREFKEY_RCONFIG_PASSWORD);
    if (password) {
      processEnv['RCLONE_CONFIG_PASS'] = password;
    }

    // Ensure WinFsp bin directory is in PATH for DLL resolution
    const winFspPaths = [
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'WinFsp', 'bin'),
      path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'WinFsp', 'bin')
    ];
    let foundWinFspBin = null;
    for (const p of winFspPaths) {
      if (fs.existsSync(p)) {
        foundWinFspBin = p;
        break;
      }
    }
    if (foundWinFspBin) {
      const pathKey = Object.keys(processEnv).find(k => k.toLowerCase() === 'path') || 'PATH';
      const existingPath = processEnv[pathKey] || '';
      if (!existingPath.split(path.delimiter).includes(foundWinFspBin)) {
        processEnv[pathKey] = foundWinFspBin + path.delimiter + existingPath;
      }
    }

    return { exe: cmdParts[0], args, env: processEnv };
  }

  // List all remotes
  listRemotes() {
    return new Promise((resolve) => {
      const listCmd = this.getSetting(PrefsFields.PREFKEY_RC_LIST_REMOTES);
      const { exe, args, env } = this.runCmd(listCmd);
      
      try {
        const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdoutData = '';
        let stderrData = '';
        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        child.stderr.on('data', (data) => {
          stderrData += data.toString();
        });
        child.on('close', (code) => {
          if (code === 0) {
            const remotes = stdoutData
              .split('\n')
              .map(line => line.trim())
              .filter(line => line.length > 0)
              .map(line => line.endsWith(':') ? line.slice(0, -1) : line);
            resolve(remotes);
          } else {
            this.log('System', `Error listing remotes: ${stderrData || 'Exit code ' + code}`);
            resolve([]);
          }
        });
        child.on('error', (err) => {
          this.log('System', `Error listing remotes: ${err.message}`);
          resolve([]);
        });
      } catch (e) {
        this.log('System', `Error listing remotes: ${e.message}`);
        resolve([]);
      }
    });
  }

  // List all remotes with details (via config dump)
  listRemotesWithDetails() {
    return new Promise((resolve) => {
      const dumpCmd = 'rclone config dump';
      const { exe, args, env } = this.runCmd(dumpCmd);
      try {
        const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdoutData = '';
        let stderrData = '';
        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        child.stderr.on('data', (data) => {
          stderrData += data.toString();
        });
        child.on('close', (code) => {
          if (code === 0) {
            try {
              const details = JSON.parse(stdoutData);
              resolve(details);
            } catch (e) {
              this.log('System', `Failed to parse config dump: ${e.message}`);
              resolve({});
            }
          } else {
            this.log('System', `Error dumping config: ${stderrData || 'Exit code ' + code}`);
            resolve({});
          }
        });
        child.on('error', (err) => {
          this.log('System', `Error dumping config: ${err.message}`);
          resolve({});
        });
      } catch (e) {
        this.log('System', `Error dumping config: ${e.message}`);
        resolve({});
      }
    });
  }

  // Get list of all providers (cached)
  getProviders() {
    if (this.providersCache) {
      return Promise.resolve(this.providersCache);
    }
    if (this.providersPromise) {
      return this.providersPromise;
    }
    this.providersPromise = new Promise((resolve) => {
      const providersCmd = 'rclone config providers';
      const { exe, args, env } = this.runCmd(providersCmd);
      try {
        const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdoutData = '';
        let stderrData = '';
        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        child.stderr.on('data', (data) => {
          stderrData += data.toString();
        });
        child.on('close', (code) => {
          if (code === 0) {
            try {
              const providers = JSON.parse(stdoutData);
              this.providersCache = providers;
              resolve(providers);
            } catch (e) {
              this.log('System', `Failed to parse providers: ${e.message}`);
              resolve([]);
            }
          } else {
            this.log('System', `Error listing providers: ${stderrData || 'Exit code ' + code}`);
            resolve([]);
          }
          this.providersPromise = null;
        });
        child.on('error', (err) => {
          this.log('System', `Error listing providers: ${err.message}`);
          resolve([]);
          this.providersPromise = null;
        });
      } catch (e) {
        this.log('System', `Error listing providers: ${e.message}`);
        resolve([]);
        this.providersPromise = null;
      }
    });
    return this.providersPromise;
  }

  // Run rclone authorize for OAuth token retrieval
  runAuthorize(provider, clientId, clientSecret, onOAuthUrl) {
    return new Promise((resolve) => {
      const rcloneExe = getBinPath('rclone.exe');
      
      const args = ['authorize', provider];
      if (clientId) args.push(clientId);
      if (clientSecret) args.push(clientSecret);
      args.push('--non-interactive');

      this.log('System', `Spawning rclone authorize: ${rcloneExe} ${args.join(' ')}`);

      const child = spawn(rcloneExe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this._activeAuthorizeProcess = child;

      let stdoutData = '';
      let stderrData = '';
      
      child.stdout.on('data', (data) => {
        stdoutData += data.toString();
      });

      child.stderr.on('data', (data) => {
        const text = data.toString();
        stderrData += text;
        
        // Parse redirect URL during OAuth
        const match = text.match(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/[^\s]*/i);
        if (match && onOAuthUrl) {
          const url = match[0];
          this.log('System', `Detected authorize URL: ${url}`);
          onOAuthUrl(url);
        }
      });

      child.on('close', (code) => {
        this.log('System', `Authorize process exited with code ${code}`);
        if (this._activeAuthorizeProcess === child) {
          this._activeAuthorizeProcess = null;
        }
        if (code === 0) {
          resolve({ success: true, token: stdoutData.trim() });
        } else {
          this.log('System', `Authorize process error: ${stderrData || 'Exit code ' + code}`);
          resolve({ success: false, error: stderrData.trim() || `Process exited with code ${code}` });
        }
      });

      child.on('error', (err) => {
        this.log('System', `Authorize process spawn error: ${err.message}`);
        if (this._activeAuthorizeProcess === child) {
          this._activeAuthorizeProcess = null;
        }
        resolve({ success: false, error: err.message });
      });
    });
  }

  // Cancel active authorize process
  cancelActiveAuthorize() {
    if (this._activeAuthorizeProcess) {
      this.log('System', 'Killing active authorize process...');
      this._activeAuthorizeProcess.kill('SIGTERM');
      this._activeAuthorizeProcess = null;
      return true;
    }
    return false;
  }

  // Obscure a password using rclone obscure
  obscurePassword(password) {
    return new Promise((resolve, reject) => {
      try {
        const rcloneExe = getBinPath('rclone.exe');
        const child = spawn(rcloneExe, ['obscure', password], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdoutData = '';
        let stderrData = '';
        
        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        
        child.stderr.on('data', (data) => {
          stderrData += data.toString();
        });
        
        child.on('close', (code) => {
          if (code === 0) {
            resolve(stdoutData.trim());
          } else {
            this.log('System', `Obscure process error: ${stderrData || 'Exit code ' + code}`);
            reject(new Error(stderrData.trim() || `Process exited with code ${code}`));
          }
        });
        
        child.on('error', (err) => {
          this.log('System', `Obscure process spawn error: ${err.message}`);
          reject(err);
        });
      } catch (e) {
        this.log('System', `Obscure process error: ${e.message}`);
        reject(e);
      }
    });
  }


  // Get status of a profile
  getStatus(profile) {
    if (this._monitors[profile]) return ProfileStatus.WATCHED;
    if (this._activeMounts[profile]) return ProfileStatus.MOUNTED;
    return ProfileStatus.DISCONNECTED;
  }

  // Read a profile's backend type from rclone.conf (best-effort)
  getProfileTypeFromConfig(profile) {
    try {
      const configPath = this.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
      if (!configPath || !fs.existsSync(configPath)) return '';
      const text = fs.readFileSync(configPath, 'utf8');
      const lines = text.split(/\r?\n/);
      let inSection = false;
      for (const raw of lines) {
        const line = raw.trim();
        if (line.startsWith('[') && line.endsWith(']')) {
          inSection = line.slice(1, -1).trim() === profile;
        } else if (inSection && line.toLowerCase().startsWith('type')) {
          const eq = line.indexOf('=');
          if (eq !== -1) return line.slice(eq + 1).trim().toLowerCase();
        }
      }
    } catch (e) {}
    return '';
  }

  // Mount profile
  mountProfile(profile, onStatusChanged) {
    if (this._activeMounts[profile]) {
      this.log(profile, 'Already mounted');
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.MOUNTED, 'Already mounted');
      return;
    }

    if (!this.isWinFspInstalled()) {
      this.log(profile, 'WinFsp is not installed. Mount aborted.');
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, 'WinFsp is required to mount. Launching installer...');
      this.installWinFsp();
      return;
    }

    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const mountPath = path.join(baseMountPath, profile);

    try {
      if (process.platform === 'win32') {
        if (!fs.existsSync(baseMountPath)) {
          fs.mkdirSync(baseMountPath, { recursive: true });
        }
        if (fs.existsSync(mountPath)) {
          const entries = fs.readdirSync(mountPath);
          if (entries.length > 0) {
            const errMsg = `Mount folder "${mountPath}" is not empty. Move or remove its files before mounting.`;
            this.log(profile, errMsg);
            if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, errMsg);
            return;
          }
          fs.rmdirSync(mountPath);
        }
      } else {
        if (!fs.existsSync(mountPath)) {
          fs.mkdirSync(mountPath, { recursive: true });
        }
      }
    } catch (e) {
      this.log(profile, `Failed to prepare mount directory: ${e.message}`);
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, `Failed to prepare mount directory: ${e.message}`);
      return;
    }

    const mountCmd = this.getSetting(PrefsFields.PREFKEY_RC_MOUNT);
    const { exe, args, env } = this.runCmd(mountCmd, {
      profile,
      source: mountPath
    });

    // Apply Streaming-Optimized Mount Preset for HTTP remotes or profiles with streamingMode enabled
    let profileOpts = {};
    try {
      const optsStr = this.getSetting(PrefsFields.HIDDENKEY_PROFILE_OPTIONS) || '{}';
      const allOpts = JSON.parse(optsStr);
      profileOpts = allOpts[profile] || {};
    } catch (e) {}

    const profileType = this.getProfileTypeFromConfig(profile);
    const globalStreaming = this.getSetting(PrefsFields.PREFKEY_STREAMING_PRESET) !== false;
    const useStreaming = profileOpts.streamingMode === true || (globalStreaming && profileType === 'http' && profileOpts.streamingMode !== false);

    if (useStreaming) {
      const streamingFlags = [
        '--vfs-read-chunk-size', '32M',
        '--vfs-read-chunk-size-limit', '256M',
        '--buffer-size', '64M',
        '--dir-cache-time', '30m',
        '--no-modtime'
      ];
      for (let i = 0; i < streamingFlags.length; i++) {
        if (!args.includes(streamingFlags[i])) {
          args.push(streamingFlags[i]);
        }
      }
      if (profileType === 'http' && !args.includes('--read-only')) {
        args.push('--read-only');
      }
      this.log(profile, 'Streaming-optimized mount preset active (32M read chunks, 64M buffer, 30m dir cache).');
    }

    // Attach local RC endpoint for live streaming speed stats
    const rcPort = this._nextRcPort++;
    if (this._nextRcPort > 56700) this._nextRcPort = 55720;
    if (!args.includes('--rc')) {
      args.push('--rc', '--rc-addr', `127.0.0.1:${rcPort}`, '--rc-no-auth');
      this._mountRcPorts[profile] = rcPort;
    }

    this.log(profile, `Mounting to ${mountPath}...`);
    if (onStatusChanged) onStatusChanged(profile, ProfileStatus.MOUNTING);

    const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    this._activeMounts[profile] = child;

    let mounted = false;

    child.stdout.on('data', (data) => {
      this.log(profile, `[stdout] ${data.toString().trim()}`);
    });

    child.stderr.on('data', (data) => {
      const msg = data.toString().trim();
      this.log(profile, `[stderr] ${msg}`);
      if (msg.toLowerCase().includes('mounted') || msg.toLowerCase().includes('the service rclone has been started')) {
        if (!mounted) {
          mounted = true;
          if (onStatusChanged) onStatusChanged(profile, ProfileStatus.MOUNTED, 'Mounted successfully');
        }
      }
    });

    child.on('close', (code) => {
      this.log(profile, `Mount process exited with code ${code}`);
      delete this._activeMounts[profile];
      delete this._mountRcPorts[profile];
      if (onStatusChanged) {
        if (code === 0 || code === null) {
          onStatusChanged(profile, ProfileStatus.DISCONNECTED, 'Unmounted successfully');
        } else {
          onStatusChanged(profile, ProfileStatus.ERROR, `Mount process terminated unexpectedly (code ${code})`);
        }
      }
    });

    // Poll for WinFsp mount point creation instead of blindly assuming success
    let checks = 0;
    const readyTimer = setInterval(() => {
      checks++;
      if (!this._activeMounts[profile] || mounted) {
        clearInterval(readyTimer);
        return;
      }
      if (fs.existsSync(mountPath)) {
        mounted = true;
        clearInterval(readyTimer);
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.MOUNTED, 'Mounted successfully');
      } else if (checks >= 16) { // 8 seconds fallback
        clearInterval(readyTimer);
        mounted = true;
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.MOUNTED, 'Mount running (check Logs if folder is empty)');
      }
    }, 500);
  }

  // Test profile connectivity with rclone lsd
  testProfile(profile) {
    return new Promise((resolve) => {
      const { exe, args, env } = this.runCmd('rclone lsd %profile: --max-depth 1', { profile });
      this.log(profile, `Testing connection: ${exe} ${args.join(' ')}`);

      let stdoutData = '';
      let stderrData = '';
      let finished = false;

      try {
        const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });

        const timer = setTimeout(() => {
          if (!finished) {
            finished = true;
            child.kill();
            const msg = 'Connection test timed out after 15 seconds.';
            this.log(profile, msg);
            resolve({ success: false, error: msg, hint: 'Check your URL, network connection, or firewall settings.' });
          }
        }, 15000);

        child.stdout.on('data', (data) => {
          stdoutData += data.toString();
        });
        child.stderr.on('data', (data) => {
          stderrData += data.toString();
        });

        child.on('close', (code) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);

          if (code === 0) {
            const lines = stdoutData
              .split(/\r?\n/)
              .map(l => l.trim())
              .filter(Boolean);
            this.log(profile, `Connection test succeeded (${lines.length} top-level folders found).`);
            resolve({
              success: true,
              itemCount: lines.length,
              message: lines.length > 0
                ? `Connected! Found ${lines.length} top-level folder(s).`
                : 'Connected! Remote is reachable (root has 0 subfolders).'
            });
          } else {
            const errText = (stderrData || `Exit code ${code}`).trim();
            const lowerErr = errText.toLowerCase();
            let hint = '';
            if (lowerErr.includes('x509') || lowerErr.includes('certificate') || lowerErr.includes('tls')) {
              hint = 'SSL certificate error detected. Enable "Ignore SSL Certificate Errors" in Edit Remote and try again.';
            } else if (lowerErr.includes('401') || lowerErr.includes('403') || lowerErr.includes('unauthorized') || lowerErr.includes('forbidden')) {
              hint = 'Authentication failed. Check your credentials or re-authorize this remote.';
            } else if (lowerErr.includes('no such host') || lowerErr.includes('connection refused')) {
              hint = 'Could not reach the server. Verify the URL/host and your internet connection.';
            }
            this.log(profile, `Connection test failed: ${errText}`);
            resolve({ success: false, error: errText, hint });
          }
        });

        child.on('error', (err) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          this.log(profile, `Connection test error: ${err.message}`);
          resolve({ success: false, error: err.message, hint: '' });
        });
      } catch (e) {
        this.log(profile, `Connection test error: ${e.message}`);
        resolve({ success: false, error: e.message, hint: '' });
      }
    });
  }

  // Unmount profile
  unmountProfile(profile, onStatusChanged) {
    const child = this._activeMounts[profile];
    if (child) {
      this.log(profile, 'Unmounting drive...');
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.UNMOUNTING);
      child.kill('SIGTERM');
      setTimeout(() => {
        if (this._activeMounts[profile]) {
          this._activeMounts[profile].kill('SIGKILL');
        }
      }, 2000);
    } else {
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.DISCONNECTED, 'Drive not mounted');
    }
  }

  // Sync profile manually
  syncProfile(profile, onStatusChanged) {
    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const syncPath = path.join(baseMountPath, profile);

    const syncCmd = this.getSetting(PrefsFields.PREFKEY_RC_SYNC);
    const { exe, args, env } = this.runCmd(syncCmd, {
      profile,
      source: syncPath
    });

    this.log(profile, `Syncing with cloud...`);
    if (onStatusChanged) onStatusChanged(profile, ProfileStatus.SYNCING);

    const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    
    let stderrData = '';
    child.stderr.on('data', (data) => {
      stderrData += data.toString();
    });

    child.on('close', (code) => {
      this.log(profile, `Sync finished with exit code ${code}`);
      const currentStatus = this.getStatus(profile);
      if (code === 0) {
        if (onStatusChanged) onStatusChanged(profile, currentStatus, 'Sync complete');
      } else {
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, `Sync failed: ${stderrData}`);
      }
    });
  }

  // Watch Profile using Chokidar
  watchProfile(profile, onStatusChanged) {
    if (this._monitors[profile]) {
      this.log(profile, 'Already watching');
      return;
    }

    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const watchPath = path.join(baseMountPath, profile);

    try {
      if (!fs.existsSync(watchPath)) {
        fs.mkdirSync(watchPath, { recursive: true });
      }
    } catch (e) {
      this.log(profile, `Failed to create watch folder: ${e.message}`);
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, `Failed to create watch folder`);
      return;
    }

    const autosync = this.getSetting(PrefsFields.PREFKEY_AUTOSYNC);
    const startWatcher = () => {
      const ignores = this.getSetting(PrefsFields.PREFKEY_IGNORE_PATTERNS).split(',');
      const ignoreRegexes = ignores.map(pattern => new RegExp(pattern));

      this.log(profile, `Initializing file monitor on ${watchPath}`);
      
      const watcher = chokidar.watch(watchPath, {
        ignored: (filePath) => {
          return ignoreRegexes.some(rx => rx.test(filePath));
        },
        persistent: true,
        ignoreInitial: true,
        awaitWriteFinish: {
          stabilityThreshold: 2000,
          pollInterval: 100
        }
      });

      this._monitors[profile] = {
        watcher,
        watchPath,
        is_synching: false
      };

      watcher
        .on('add', filePath => this.onFileEvent(profile, 'add', filePath, onStatusChanged))
        .on('change', filePath => this.onFileEvent(profile, 'change', filePath, onStatusChanged))
        .on('unlink', filePath => this.onFileEvent(profile, 'unlink', filePath, onStatusChanged))
        .on('addDir', filePath => this.onFileEvent(profile, 'addDir', filePath, onStatusChanged))
        .on('unlinkDir', filePath => this.onFileEvent(profile, 'unlinkDir', filePath, onStatusChanged))
        .on('error', error => {
          this.log(profile, `Watcher error: ${error.message}`);
          if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, `Watcher error: ${error.message}`);
        });

      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.WATCHED, 'Watching files');
    };

    if (autosync) {
      this.log(profile, 'Performing auto-sync before watching...');
      this.syncProfile(profile, (p, status, msg) => {
        if (status === ProfileStatus.ERROR) {
          this.log(profile, `Auto-sync failed: ${msg}. Starting watcher anyway.`);
        }
        startWatcher();
      });
    } else {
      startWatcher();
    }
  }

  // Handle chokidar event
  onFileEvent(profile, event, filePath, onStatusChanged) {
    const monitor = this._monitors[profile];
    if (!monitor || monitor.is_synching) return;

    this.log(profile, `Detected file event: ${event} on ${filePath}`);
    const relativePath = path.relative(monitor.watchPath, filePath).replace(/\\/g, '/');

    let cmdString = '';
    let replacements = { profile, destination: relativePath };

    if (event === 'add' || event === 'change') {
      cmdString = this.getSetting(PrefsFields.PREFKEY_RC_CREATE_DIR);
      replacements.source = filePath;
    } else if (event === 'unlink') {
      cmdString = this.getSetting(PrefsFields.PREFKEY_RC_DELETE_FILE);
    } else if (event === 'addDir') {
      cmdString = this.getSetting(PrefsFields.PREFKEY_RC_CREATE_DIR);
      replacements.source = filePath;
    } else if (event === 'unlinkDir') {
      cmdString = this.getSetting(PrefsFields.PREFKEY_RC_DELETE_DIR);
    }

    if (!cmdString) return;

    const { exe, args, env } = this.runCmd(cmdString, replacements);
    
    monitor.is_synching = true;
    if (onStatusChanged) onStatusChanged(profile, ProfileStatus.SYNCING);

    this.log(profile, `Syncing change: ${event} ${relativePath}`);

    const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.on('close', (code) => {
      monitor.is_synching = false;
      const currentStatus = this.getStatus(profile);
      if (code === 0) {
        this.log(profile, `Sync change successful`);
        if (onStatusChanged) onStatusChanged(profile, currentStatus, `Synced: ${relativePath}`);
      } else {
        this.log(profile, `Sync change failed with code ${code}`);
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, `Sync failed for ${relativePath}`);
      }
    });
  }

  // Stop watching profile
  unwatchProfile(profile, onStatusChanged) {
    const monitor = this._monitors[profile];
    if (monitor) {
      this.log(profile, 'Stopping file monitor...');
      monitor.watcher.close();
      delete this._monitors[profile];
      if (onStatusChanged) onStatusChanged(profile, ProfileStatus.DISCONNECTED, 'File monitor stopped');
    }
  }

  // Reconnect profile
  reconnectProfile(profile) {
    const rcloneExe = getBinPath('rclone.exe');
    const fullCmd = `"${rcloneExe}" config reconnect ${profile}:`;
    this.log(profile, `Launching reconnect terminal...`);
    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', fullCmd], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true
    }).unref();
  }

  // Open config in terminal
  addConfig() {
    const rcloneExe = getBinPath('rclone.exe');
    const fullCmd = `"${rcloneExe}" config`;
    this.log('System', 'Launching rclone config terminal...');
    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/k', fullCmd], {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true
    }).unref();
  }

  // Delete remote config
  deleteConfig(profile, onStatusChanged) {
    return new Promise((resolve, reject) => {
      if (this.getStatus(profile) !== ProfileStatus.DISCONNECTED) {
        const errMsg = 'Cannot delete active remote. Disconnect it first.';
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, errMsg);
        return reject(new Error(errMsg));
      }

      const deleteCmd = this.getSetting(PrefsFields.PREFKEY_RC_DELETE_CONFIG);
      const { exe, args, env } = this.runCmd(deleteCmd, { profile });

      this.log(profile, 'Deleting remote configuration...');
      const child = spawn(exe, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      
      let stderrData = '';
      child.stderr.on('data', (data) => {
        stderrData += data.toString();
      });

      child.on('close', (code) => {
        if (code === 0) {
          if (onStatusChanged) onStatusChanged(profile, ProfileStatus.DELETED, 'Successfully deleted');
          resolve();
        } else {
          const errMsg = stderrData || `Exit code ${code}`;
          this.log(profile, `Error deleting config: ${errMsg}`);
          if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, errMsg);
          reject(new Error(errMsg));
        }
      });
      
      child.on('error', (err) => {
        this.log(profile, `Error deleting config: ${err.message}`);
        if (onStatusChanged) onStatusChanged(profile, ProfileStatus.ERROR, err.message);
        reject(err);
      });
    });
  }

  // Disengage profile (Mount or Watch)
  disengageProfile(profile, onStatusChanged) {
    const status = this.getStatus(profile);
    if (status === ProfileStatus.MOUNTED) {
      this.unmountProfile(profile, onStatusChanged);
    } else if (status === ProfileStatus.WATCHED) {
      this.unwatchProfile(profile, onStatusChanged);
    }
  }

  // Monitor rclone.conf for external changes
  monitorConfigFile(onChanged) {
    const configPath = this.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
    if (!configPath || !fs.existsSync(configPath)) return;

    if (this._configMonitor) {
      this._configMonitor.close();
    }

    this._configMonitor = fs.watch(configPath, (eventType) => {
      if (eventType === 'change' && onChanged) {
        onChanged();
      }
    });
  }

  // Register TAPNET root node in Windows File Explorer Navigation Pane (HKCU, no admin required)
  registerExplorerNavPane() {
    if (process.platform !== 'win32') return { success: false, reason: 'Windows only' };
    try {
      const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
      if (!baseMountPath) return { success: false, reason: 'Base mount path is empty' };
      if (!fs.existsSync(baseMountPath)) {
        fs.mkdirSync(baseMountPath, { recursive: true });
      }

      // Hide rclone.conf inside baseMountPath so only mounted drives show in Navigation Pane
      const configPath = this.getSetting(PrefsFields.PREFKEY_RCONFIG_FILE_PATH);
      if (configPath && fs.existsSync(configPath) && path.dirname(configPath).toLowerCase() === baseMountPath.toLowerCase()) {
        spawnSync('attrib', ['+h', configPath]);
      }

      const escapedTarget = baseMountPath.replace(/'/g, "''");
      const clsid = VIBE_NAV_CLSID;
      const psScript = `
        $ErrorActionPreference = 'Stop'
        $clsid = '${clsid}'
        $base = "HKCU:\\Software\\Classes\\CLSID\\$clsid"
        New-Item -Path $base -Force | Out-Null
        Set-ItemProperty -Path $base -Name '(Default)' -Value 'VIBE'
        New-ItemProperty -Path $base -Name 'System.IsPinnedToNameSpaceTree' -Value 1 -PropertyType DWord -Force | Out-Null
        New-ItemProperty -Path $base -Name 'SortOrderIndex' -Value 66 -PropertyType DWord -Force | Out-Null

        New-Item -Path "$base\\DefaultIcon" -Force | Out-Null
        Set-ItemProperty -Path "$base\\DefaultIcon" -Name '(Default)' -Value 'C:\\Windows\\System32\\imageres.dll,-1040'

        New-Item -Path "$base\\InProcServer32" -Force | Out-Null
        Set-ItemProperty -Path "$base\\InProcServer32" -Name '(Default)' -Value '%SystemRoot%\\system32\\shell32.dll'

        New-Item -Path "$base\\Instance" -Force | Out-Null
        New-ItemProperty -Path "$base\\Instance" -Name 'CLSID' -Value '{0E5AAE11-A475-4c5b-AB00-C66DE400274E}' -PropertyType String -Force | Out-Null

        New-Item -Path "$base\\Instance\\InitPropertyBag" -Force | Out-Null
        New-ItemProperty -Path "$base\\Instance\\InitPropertyBag" -Name 'Attributes' -Value 17 -PropertyType DWord -Force | Out-Null
        New-ItemProperty -Path "$base\\Instance\\InitPropertyBag" -Name 'TargetFolderPath' -Value '${escapedTarget}' -PropertyType ExpandString -Force | Out-Null

        New-Item -Path "$base\\ShellFolder" -Force | Out-Null
        New-ItemProperty -Path "$base\\ShellFolder" -Name 'FolderValueFlags' -Value 40 -PropertyType DWord -Force | Out-Null
        New-ItemProperty -Path "$base\\ShellFolder" -Name 'Attributes' -Value 0xf080004d -PropertyType DWord -Force | Out-Null

        $ns = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Desktop\\NameSpace\\$clsid"
        New-Item -Path $ns -Force | Out-Null
        Set-ItemProperty -Path $ns -Name '(Default)' -Value 'VIBE'

        $hide = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel"
        New-Item -Path $hide -Force | Out-Null
        New-ItemProperty -Path $hide -Name $clsid -Value 1 -PropertyType DWord -Force | Out-Null
      `;

      const res = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], { encoding: 'utf8' });
      if (res.status === 0) {
        this.log('System', `Registered VIBE in File Explorer Navigation Pane -> ${baseMountPath}`);
        return { success: true };
      } else {
        this.log('System', `Failed to register Navigation Pane: ${res.stderr || res.stdout}`);
        return { success: false, error: res.stderr || res.stdout };
      }
    } catch (e) {
      this.log('System', `Failed to register Navigation Pane: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  // Unregister VIBE root node from Windows File Explorer Navigation Pane
  unregisterExplorerNavPane() {
    if (process.platform !== 'win32') return { success: false, reason: 'Windows only' };
    try {
      const clsid = VIBE_NAV_CLSID;
      const psScript = `
        $clsid = '${clsid}'
        Remove-Item -Path "HKCU:\\Software\\Classes\\CLSID\\$clsid" -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -Path "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Desktop\\NameSpace\\$clsid" -Recurse -Force -ErrorAction SilentlyContinue
        Remove-ItemProperty -Path "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel" -Name $clsid -Force -ErrorAction SilentlyContinue
      `;
      spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript]);
      this.log('System', 'Unregistered VIBE from File Explorer Navigation Pane.');
      return { success: true };
    } catch (e) {
      this.log('System', `Failed to unregister Navigation Pane: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  // Sync File Explorer Navigation Pane registration with current user preference
  syncExplorerNavPane() {
    const enabled = this.getSetting(PrefsFields.PREFKEY_EXPLORER_NAV_PANE);
    if (enabled !== false) {
      return this.registerExplorerNavPane();
    } else {
      return this.unregisterExplorerNavPane();
    }
  }

  // Pin or unpin an individual mounted folder in Windows Quick Access
  pinMountToQuickAccess(mountPath, pin = true) {
    if (process.platform !== 'win32') return;
    try {
      const escaped = mountPath.replace(/'/g, "''");
      const verb = pin ? 'pintohome' : 'unpinfromhome';
      const psCmd = `$s = New-Object -ComObject Shell.Application; $f = $s.Namespace('${escaped}'); if ($f) { $f.Self.InvokeVerb('${verb}') }`;
      spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCmd]);
    } catch (e) {
      this.log('System', `Quick Access ${pin ? 'pin' : 'unpin'} failed: ${e.message}`);
    }
  }

  // Create Explorer Navigation Pane & Shortcut for Windows
  createExplorerShortcut(profile) {
    if (process.platform !== 'win32') return;
    try {
      if (this.getSetting(PrefsFields.PREFKEY_EXPLORER_NAV_PANE) !== false) {
        this.registerExplorerNavPane();
      }
      const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
      const targetPath = path.join(baseMountPath, profile);

      if (this.getSetting(PrefsFields.PREFKEY_PIN_QUICK_ACCESS)) {
        this.pinMountToQuickAccess(targetPath, true);
      }

      const shortcutsDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Network Shortcuts');
      if (!fs.existsSync(shortcutsDir)) {
        fs.mkdirSync(shortcutsDir, { recursive: true });
      }
      
      const lnkPath = path.join(shortcutsDir, `${profile}.lnk`);
      const escapedLnk = lnkPath.replace(/'/g, "''");
      const escapedTarget = targetPath.replace(/'/g, "''");
      const psCmd = `$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('${escapedLnk}'); $s.TargetPath = '${escapedTarget}'; $s.Save()`;
      
      this.log(profile, `Creating Explorer shortcut at ${lnkPath}`);
      spawnSync('powershell', ['-NoProfile', '-Command', psCmd]);
    } catch (e) {
      this.log(profile, `Failed to create explorer shortcut: ${e.message}`);
    }
  }

  // Remove Explorer Shortcut & Quick Access Pin
  removeExplorerShortcut(profile) {
    if (process.platform !== 'win32') return;
    try {
      const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
      const targetPath = path.join(baseMountPath, profile);
      if (this.getSetting(PrefsFields.PREFKEY_PIN_QUICK_ACCESS)) {
        this.pinMountToQuickAccess(targetPath, false);
      }

      const shortcutsDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Network Shortcuts');
      const lnkPath = path.join(shortcutsDir, `${profile}.lnk`);
      if (fs.existsSync(lnkPath)) {
        this.log(profile, `Removing Explorer shortcut: ${lnkPath}`);
        fs.unlinkSync(lnkPath);
      }
    } catch (e) {
      this.log(profile, `Failed to remove explorer shortcut: ${e.message}`);
    }
  }

  // Open mount folder in explorer
  openFolder(profile) {
    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const mountPath = path.join(baseMountPath, profile);
    if (fs.existsSync(mountPath)) {
      spawn('explorer.exe', [mountPath]);
    }
  }

  // Open RING base mount folder in Explorer
  openBaseMountFolder() {
    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    if (baseMountPath) {
      if (!fs.existsSync(baseMountPath)) {
        fs.mkdirSync(baseMountPath, { recursive: true });
      }
      spawn('explorer.exe', [baseMountPath]);
    }
  }

  // Disconnect all active mounts and watchers
  disconnectAll(onStatusChanged) {
    for (const profile of Object.keys(this._activeMounts)) {
      this.unmountProfile(profile, onStatusChanged);
    }
    for (const profile of Object.keys(this._monitors)) {
      this.unwatchProfile(profile, onStatusChanged);
    }
  }

  // Clean up all active mounts and watchers on shutdown
  shutdown() {
    this.log('System', 'Shutting down active connections...');
    for (const profile of Object.keys(this._activeMounts)) {
      this.unmountProfile(profile);
      this.removeExplorerShortcut(profile);
    }
    for (const profile of Object.keys(this._monitors)) {
      this.unwatchProfile(profile);
    }
    if (this._configMonitor) {
      this._configMonitor.close();
    }
  }

  // Extract mountable subdirectory links from an HTML directory/portal page
  extractDirectoryLinks(html, baseUrl, baseId) {
    const links = [];
    const seen = new Set();
    const regex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match;
    while ((match = regex.exec(html)) !== null && links.length < 30) {
      const href = match[1].trim();
      const rawLabel = match[2].replace(/<[^>]+>/g, '').trim();
      if (
        !href ||
        href.startsWith('#') ||
        href.startsWith('?') ||
        href.startsWith('javascript:') ||
        href === '/' ||
        href === '../' ||
        href === './' ||
        rawLabel.toLowerCase().includes('parent directory')
      ) {
        continue;
      }
      if (!href.endsWith('/')) continue;
      let resolved;
      try {
        resolved = new URL(href, baseUrl).href;
      } catch (e) {
        continue;
      }
      if (resolved === baseUrl || seen.has(resolved)) continue;
      seen.add(resolved);

      let label = rawLabel.replace(/\/$/, '').trim();
      if (!label) {
        try {
          const segs = decodeURIComponent(new URL(resolved).pathname).split('/').filter(Boolean);
          label = segs[segs.length - 1] || resolved;
        } catch (e) {
          label = href;
        }
      }
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'dir';
      links.push({
        id: `${baseId}-${slug}`,
        name: label,
        url: resolved
      });
    }
    return links;
  }

  // Probe a single HTTP/HTTPS FTP directory URL (detects reachability, latency, SSL bypass need, and directory index)
  probeHttpServer(entry, timeoutMs = 4000) {
    const attempt = (targetUrl, insecure = false, redirectDepth = 0) => {
      return new Promise((resolve) => {
        const start = Date.now();
        let parsed;
        try {
          parsed = new URL(targetUrl);
        } catch (e) {
          return resolve({ online: false, error: 'Invalid URL' });
        }

        const isHttps = parsed.protocol === 'https:';
        const client = isHttps ? https : http;
        const options = {
          method: 'GET',
          timeout: timeoutMs,
          headers: {
            'User-Agent': 'VIBE-OneClickFTP/1.0',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
          }
        };
        if (isHttps) {
          options.rejectUnauthorized = !insecure;
        }

        let settled = false;
        const done = (resObj) => {
          if (!settled) {
            settled = true;
            resolve(resObj);
          }
        };

        const analyzeBody = (body, statusCode, latencyMs, finalUrl) => {
          const lower = body.toLowerCase();
          const subLinks = this.extractDirectoryLinks(body, finalUrl, entry.id || 'ftp');
          const isDirIndex =
            lower.includes('index of') ||
            lower.includes('_h5ai') ||
            lower.includes('parent directory') ||
            lower.includes('href="../"') ||
            subLinks.length >= 2;

          // Reachable page. Only mark "mountable" when it looks like a real directory index.
          // Portals (Emby/Jellyfin/login pages) are online but not mountable via rclone's HTTP remote.
          const looksLikePortal = /emby|jellyfin|login|sign in|signin|password|dashboard|web client/i.test(lower);
          const likelyDirIndex = isDirIndex || subLinks.length > 0;
          return {
            online: true,
            statusCode,
            latencyMs,
            skipSsl: insecure,
            finalUrl,
            mountable: likelyDirIndex,
            isDirIndex: likelyDirIndex,
            isPortal: !likelyDirIndex && looksLikePortal,
            subLinks
          };
        };

        const req = client.request(parsed, options, (res) => {
          const latencyMs = Date.now() - start;
          const statusCode = res.statusCode || 0;
          const location = res.headers && res.headers.location;

          // Follow redirects (Circle FTP commonly redirects between hosts/schemes)
          if ([301, 302, 303, 307, 308].includes(statusCode) && location && redirectDepth < 3) {
            res.resume();
            let nextUrl;
            try {
              nextUrl = new URL(location, targetUrl).href;
            } catch (e) {
              return done({ online: false, statusCode, latencyMs, error: `Bad redirect` });
            }
            return done({ __redirect: nextUrl });
          }

          // Some BDIX servers respond 401/403 for protected roots but are still reachable.
          if ([401, 403].includes(statusCode)) {
            res.resume();
            return done({
              online: true,
              statusCode,
              latencyMs,
              skipSsl: insecure,
              finalUrl: targetUrl,
              mountable: false,
              authRequired: true,
              error: `HTTP ${statusCode} (auth required)`
            });
          }

          if (statusCode >= 400) {
            res.resume();
            return done({ online: false, statusCode, latencyMs, error: `HTTP ${statusCode}` });
          }

          let body = '';
          res.on('data', (chunk) => {
            if (body.length < 65536) {
              body += chunk.toString('utf8');
            } else {
              // We have enough to classify the page; stop downloading.
              try { res.destroy(); } catch (e) {}
            }
          });
          const finish = () => done(analyzeBody(body, statusCode, latencyMs, targetUrl));
          res.on('end', finish);
          res.on('close', finish);
          res.on('error', finish);
        });

        req.on('timeout', () => {
          req.destroy();
          done({ online: false, error: 'Timed out' });
        });

        req.on('error', (err) => {
          const code = err.code || '';
          const msg = err.message || '';
          const isSslErr =
            isHttps &&
            !insecure &&
            (code.includes('CERT') ||
              code.includes('TLS') ||
              code.includes('SSL') ||
              msg.toLowerCase().includes('certificate') ||
              msg.toLowerCase().includes('wrong version number'));
          done({ online: false, isSslErr, error: code || msg });
        });

        req.end();
      });
    };

    const runWithRedirects = async (insecure = false) => {
      let current = entry.url;
      for (let i = 0; i < 4; i++) {
        const res = await attempt(current, insecure, i);
        if (res && res.__redirect) {
          current = res.__redirect;
          continue;
        }
        return res;
      }
      return { online: false, error: 'Too many redirects' };
    };

    return runWithRedirects(false).then((firstRes) => {
      if (!firstRes.online && firstRes.isSslErr) {
        return runWithRedirects(true).then((retryRes) => ({
          ...entry,
          ...retryRes
        }));
      }
      return { ...entry, ...firstRes };
    });
  }

  // Detect installed VLC or MPV media player on Windows
  detectMediaPlayer() {
    const candidates = [
      { name: 'VLC', path: path.join(process.env['ProgramFiles'] || 'C:\\Program Files', 'VideoLAN', 'VLC', 'vlc.exe') },
      { name: 'VLC', path: path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'VideoLAN', 'VLC', 'vlc.exe') },
      { name: 'MPV', path: path.join(process.env['LOCALAPPDATA'] || '', 'Programs', 'mpv', 'mpv.exe') },
      { name: 'MPV', path: path.join(process.env['USERPROFILE'] || '', 'scoop', 'shims', 'mpv.exe') },
      { name: 'MPV', path: 'C:\\ProgramData\\chocolatey\\bin\\mpv.exe' }
    ];
    for (const c of candidates) {
      if (c.path && fs.existsSync(c.path)) {
        return c;
      }
    }
    // Fallback check on PATH via where.exe
    for (const bin of [{ name: 'VLC', cmd: 'vlc.exe' }, { name: 'MPV', cmd: 'mpv.exe' }]) {
      const res = spawnSync('where', [bin.cmd], { encoding: 'utf8' });
      if (res.status === 0 && res.stdout.trim()) {
        return { name: bin.name, path: res.stdout.trim().split(/\r?\n/)[0].trim() };
      }
    }
    return null;
  }

  // List directories and files inside a mounted profile folder (for in-app Video Picker)
  listMountedDirectory(profile, relPath = '') {
    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const rootPath = path.resolve(path.join(baseMountPath, profile));
    const targetPath = path.resolve(path.join(rootPath, relPath || ''));

    // Prevent path traversal outside the mounted profile root
    if (!targetPath.toLowerCase().startsWith(rootPath.toLowerCase())) {
      return { success: false, error: 'Invalid path.' };
    }
    if (!fs.existsSync(targetPath)) {
      return { success: false, error: 'Mounted folder is not accessible yet. Wait a second and try again.' };
    }

    const videoExts = new Set(['.mkv', '.mp4', '.avi', '.mov', '.webm', '.m4v', '.ts', '.wmv', '.flv', '.mpg', '.mpeg', '.m2ts']);
    try {
      const dirents = fs.readdirSync(targetPath, { withFileTypes: true });
      const items = [];
      for (const d of dirents) {
        const entryFull = path.join(targetPath, d.name);
        const entryRel = path.relative(rootPath, entryFull).replace(/\\/g, '/');
        const isDir = d.isDirectory();
        let size = 0;
        if (!isDir) {
          try {
            size = fs.statSync(entryFull).size || 0;
          } catch (e) {}
        }
        const ext = path.extname(d.name).toLowerCase();
        items.push({
          name: d.name,
          relPath: entryRel,
          isDir,
          isVideo: !isDir && videoExts.has(ext),
          size
        });
      }
      // Sort: folders first, then videos, then other files (alphabetically)
      items.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        if (a.isVideo !== b.isVideo) return a.isVideo ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      });
      return {
        success: true,
        currentRelPath: path.relative(rootPath, targetPath).replace(/\\/g, '/'),
        items
      };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // Open a mounted profile folder or specific video file directly in VLC or MPV
  openInMediaPlayer(profile, relPath = '') {
    const baseMountPath = this.getSetting(PrefsFields.PREFKEY_BASE_MOUNT_PATH);
    const rootPath = path.resolve(path.join(baseMountPath, profile));
    const targetPath = path.resolve(path.join(rootPath, relPath || ''));

    if (!targetPath.toLowerCase().startsWith(rootPath.toLowerCase())) {
      return { success: false, error: 'Invalid path.' };
    }
    if (!fs.existsSync(targetPath)) {
      return { success: false, error: 'Target file or folder is not ready yet.' };
    }
    const player = this.detectMediaPlayer();
    if (!player) {
      return { success: false, fallbackPath: targetPath, error: 'VLC or MPV not found.' };
    }
    try {
      spawn(player.path, [targetPath], { detached: true, stdio: 'ignore' }).unref();
      this.log(profile, `Playing "${relPath || profile}" in ${player.name}`);
      return { success: true, player: player.name };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // Query live streaming speed & transfer stats from a mounted profile's local RC endpoint
  getMountStats(profile) {
    const port = this._mountRcPorts[profile];
    if (!port || !this._activeMounts[profile]) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const req = http.request(
        { hostname: '127.0.0.1', port, path: '/core/stats', method: 'POST', timeout: 600 },
        (res) => {
          let body = '';
          res.on('data', (chunk) => { body += chunk.toString(); });
          res.on('end', () => {
            try {
              const data = JSON.parse(body);
              resolve({
                speed: data.speed || 0,
                bytes: data.bytes || 0,
                transfers: Array.isArray(data.transferring) ? data.transferring.length : 0
              });
            } catch (e) {
              resolve(null);
            }
          });
        }
      );
      req.on('timeout', () => { req.destroy(); resolve(null); });
      req.on('error', () => resolve(null));
      req.end();
    });
  }

  // Query live stats for all mounted profiles
  async getAllMountStats() {
    const profiles = Object.keys(this._activeMounts);
    const stats = {};
    await Promise.all(
      profiles.map(async (p) => {
        const s = await this.getMountStats(p);
        if (s) stats[p] = s;
      })
    );
    return stats;
  }

  // Custom FTP server list management (saved in electron-store)
  getCustomFtpServers() {
    try {
      const raw = this.getSetting(PrefsFields.HIDDENKEY_CUSTOM_FTP_SERVERS) || '[]';
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  addCustomFtpServer(entry) {
    const list = this.getCustomFtpServers();
    const cleanUrl = (entry.url || '').trim();
    if (!cleanUrl) return list;
    const filtered = list.filter(s => s.url !== cleanUrl);
    const safeId = (entry.id || 'custom-ftp').replace(/[^a-zA-Z0-9_\-]/g, '-');
    filtered.unshift({
      id: safeId,
      name: (entry.name || safeId).trim(),
      group: (entry.group || 'My Saved Servers').trim(),
      url: cleanUrl,
      isCustom: true
    });
    this.setSetting(PrefsFields.HIDDENKEY_CUSTOM_FTP_SERVERS, JSON.stringify(filtered));
    return filtered;
  }

  removeCustomFtpServer(url) {
    const list = this.getCustomFtpServers().filter(s => s.url !== url);
    this.setSetting(PrefsFields.HIDDENKEY_CUSTOM_FTP_SERVERS, JSON.stringify(list));
    return list;
  }

  importCustomFtpServers(entries) {
    if (!Array.isArray(entries)) return this.getCustomFtpServers();
    const current = this.getCustomFtpServers();
    const byUrl = new Map(current.map(s => [s.url, s]));
    for (const item of entries) {
      if (item && typeof item.url === 'string' && item.url.trim()) {
        const cleanUrl = item.url.trim();
        const safeId = (item.id || item.name || 'imported-ftp').toLowerCase().replace(/[^a-z0-9_\-]+/g, '-').replace(/^-|-$/g, '') || 'imported-ftp';
        byUrl.set(cleanUrl, {
          id: safeId,
          name: (item.name || safeId).trim(),
          group: (item.group || 'My Saved Servers').trim(),
          url: cleanUrl,
          isCustom: true
        });
      }
    }
    const merged = Array.from(byUrl.values());
    this.setSetting(PrefsFields.HIDDENKEY_CUSTOM_FTP_SERVERS, JSON.stringify(merged));
    return merged;
  }

  // Scan all built-in + user-saved BDIX / HTTP-FTP servers in parallel
  async scanFtpServers() {
    const customList = this.getCustomFtpServers().map(s => ({ ...s, isCustom: true }));
    const seenUrls = new Set(customList.map(s => s.url));
    const combined = [
      ...customList,
      ...BDIX_FTP_CATALOG.filter(s => !seenUrls.has(s.url))
    ];
    const results = await Promise.all(
      combined.map((entry) => this.probeHttpServer(entry, 4000))
    );
    return results;
  }
}

module.exports = {
  RcloneHelper,
  PrefsFields,
  ProfileStatus,
  BDIX_FTP_CATALOG
};
