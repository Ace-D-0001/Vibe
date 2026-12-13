// Download queue, library, unpacking, virus scan and one-click install.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ARCHIVE_PART = /\.(rar|zip|7z|r\d\d|z\d\d|0\d\d)$/i;

function sanitizeName(text) {
  const clean = String(text || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120);
  if (!clean || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) return 'download';
  return clean;
}

function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function walk(dir, depth = 3, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0) walk(full, depth - 1, out);
    } else if (e.isFile()) {
      let size = 0;
      try { size = fs.statSync(full).size; } catch (err) {}
      out.push({ path: full, name: e.name, size });
    }
  }
  return out;
}

// First volume of each archive set, plus every file belonging to that set
function findArchiveSets(files) {
  const sets = [];
  for (const f of files) {
    const n = f.name.toLowerCase();
    let stem = null;
    let m;
    if ((m = n.match(/^(.*)\.part0*1\.rar$/))) stem = { key: m[1], rx: /^\.part\d+\.rar$/ };
    else if (/\.part\d+\.rar$/.test(n)) continue;
    else if ((m = n.match(/^(.*)\.rar$/))) stem = { key: m[1], rx: /^\.(rar|r\d\d)$/ };
    else if ((m = n.match(/^(.*)\.(zip|7z)\.001$/))) stem = { key: `${m[1]}.${m[2]}`, rx: /^\.\d{3}$/ };
    else if ((m = n.match(/^(.*)\.zip$/))) stem = { key: m[1], rx: /^\.(zip|z\d\d)$/ };
    else if ((m = n.match(/^(.*)\.7z$/))) stem = { key: m[1], rx: /^\.7z$/ };
    if (!stem) continue;
    const dir = path.dirname(f.path);
    const members = files.filter((x) => path.dirname(x.path) === dir &&
      x.name.toLowerCase().startsWith(stem.key) && stem.rx.test(x.name.toLowerCase().slice(stem.key.length)));
    sets.push({ first: f, members });
  }
  return sets;
}

function which(candidates) {
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

function run(exe, args, onData, onChild) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ code: -1, output: e.message });
    }
    if (onChild) onChild(child);
    let output = '';
    const take = (d) => {
      const text = d.toString();
      output = (output + text).slice(-4000);
      if (onData) onData(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => resolve({ code: -1, output: e.message }));
    child.on('close', (code) => resolve({ code, output }));
  });
}

function findExtractor(archive) {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const seven = which([path.join(pf, '7-Zip', '7z.exe'), path.join(pf86, '7-Zip', '7z.exe')]);
  if (seven) return { exe: seven, args: (dest) => ['x', archive, `-o${dest}`, '-y'] };
  const rar = which([path.join(pf, 'WinRAR', 'WinRAR.exe'), path.join(pf86, 'WinRAR', 'WinRAR.exe')]);
  if (rar) return { exe: rar, args: (dest) => ['x', '-y', '-ibck', archive, dest + path.sep] };
  // Windows 10/11 ship bsdtar, which reads zip, 7z and most rar files
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar) && !/\.001$/.test(archive)) return { exe: tar, args: (dest) => ['-xf', archive, '-C', dest] };
  return null;
}

// Windows Defender custom scan. Exit code 2 means a threat was found.
async function virusScan(target) {
  if (process.platform !== 'win32') return { scanned: false, reason: 'Windows only' };
  const exe = which([path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe')]);
  if (!exe) return { scanned: false, reason: 'Windows Defender was not found' };
  const res = await run(exe, ['-Scan', '-ScanType', '3', '-File', target]);
  if (res.code === 0) return { scanned: true, clean: true };
  if (res.code === 2) return { scanned: true, clean: false };
  return { scanned: false, reason: `Defender exited with code ${res.code}` };
}

class DownloadManager {
  // deps: { store, rclonePath(), notify(channel, data), shell, app }
  constructor(deps) {
    this.deps = deps;
    this.jobs = [];
    this.nextId = 1;
  }

  // ---------- library ----------
  library() {
    return (this.deps.store.get('library') || []).filter((item) => fs.existsSync(item.dir));
  }

  saveLibrary(items) {
    this.deps.store.set('library', items);
    this.deps.notify('library-changed', {});
  }

  item(id) {
    return this.library().find((i) => i.id === id) || null;
  }

  updateItem(id, patch) {
    this.saveLibrary(this.library().map((i) => (i.id === id ? { ...i, ...patch } : i)));
  }

  // ---------- queue ----------
  list() {
    return this.jobs.map(({ child, request, ...job }) => job);
  }

  emit() {
    this.deps.notify('downloads-changed', this.list());
  }

  enqueue(request) {
    if (!/^https?:\/\//i.test(request.url || '')) return { success: false, error: 'Only http(s) sources can be downloaded.' };
    if (!request.destFolder) return { success: false, error: 'Choose a download folder first.' };
    const title = sanitizeName(request.title);
    const dest = path.join(request.destFolder, title);
    const busy = this.jobs.find((j) => j.dest === dest && ['queued', 'downloading', 'unpacking', 'scanning'].includes(j.status));
    if (busy) return { success: false, error: 'This is already in the queue.' };
    const job = {
      id: this.nextId++, title, dest, kind: request.kind || 'software', url: request.url,
      status: 'queued', percent: 0, detail: 'Waiting', request
    };
    this.jobs = this.jobs.filter((j) => j.dest !== dest);
    this.jobs.push(job);
    this.emit();
    this.pump();
    return { success: true, id: job.id };
  }

  pump() {
    if (this.jobs.some((j) => ['downloading', 'unpacking', 'scanning'].includes(j.status))) return;
    const job = this.jobs.find((j) => j.status === 'queued');
    if (job) this.runJob(job);
  }

  set(job, patch) {
    Object.assign(job, patch);
    this.emit();
  }

  cancel(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return { success: false };
    if (['done', 'error', 'cancelled'].includes(job.status)) {
      this.jobs = this.jobs.filter((j) => j !== job);
    } else {
      job.status = 'cancelled';
      job.detail = 'Cancelled. Retry keeps the files already finished.';
      if (job.child) job.child.kill();
    }
    this.emit();
    this.pump();
    return { success: true };
  }

  retry(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || !['error', 'cancelled'].includes(job.status) || job.child) return { success: false };
    this.set(job, { status: 'queued', percent: 0, detail: 'Waiting' });
    this.pump();
    return { success: true };
  }

  shutdown() {
    for (const job of this.jobs) if (job.child) job.child.kill();
  }

  // rclone's HTTP backend; the address goes in a flag so ':' and ',' in it cannot break the path
  rcloneArgs({ url, isDir, skipSsl }, dest) {
    const common = ['--retries', '3', '--low-level-retries', '10', '--stats', '1s', '--stats-one-line', '--stats-log-level', 'NOTICE'];
    let args;
    if (isDir) {
      const base = url.endsWith('/') ? url : `${url}/`;
      args = ['copy', ':http:', dest, '--http-url', base, '--transfers', '4', ...common];
    } else {
      const slash = url.lastIndexOf('/') + 1;
      const fileName = decodeURIComponent(url.slice(slash).split(/[?#]/)[0]);
      const local = sanitizeName(fileName);
      args = ['copyto', `:http:${fileName}`, path.join(dest, local), '--http-url', url.slice(0, slash), '--multi-thread-streams', '4', ...common];
    }
    if (skipSsl) args.push('--no-check-certificate');
    return args;
  }

  async runJob(job) {
    const request = job.request;
    const attempt = {};
    job.attempt = attempt;
    const cancelled = () => job.status === 'cancelled' || job.attempt !== attempt;
    const track = (child) => { job.child = child; };
    try {
      fs.mkdirSync(job.dest, { recursive: true });

      const free = this.deps.freeBytes(job.dest);
      if (free !== null && request.expectedBytes && request.expectedBytes * (request.unpack ? 2 : 1) > free) {
        const gb = (n) => (n / 1024 ** 3).toFixed(1);
        throw new Error(`Not enough disk space: about ${gb(request.expectedBytes * (request.unpack ? 2 : 1))} GB needed, ${gb(free)} GB free.`);
      }

      this.set(job, { status: 'downloading', detail: 'Connecting…' });
      const res = await run(this.deps.rclonePath(), this.rcloneArgs(request, job.dest), (text) => {
        const line = text.trim().split(/\r?\n/).pop();
        const pct = line.match(/(\d{1,3})%/);
        if (!cancelled()) this.set(job, { percent: pct ? Math.min(100, Number(pct[1])) : job.percent, detail: line.replace(/^.*NOTICE:\s*/, '') });
      }, track);
      job.child = null;
      if (cancelled()) return;
      if (res.code !== 0) throw new Error(res.output.trim().split(/\r?\n/).slice(-2).join(' ') || `rclone exited with code ${res.code}`);

      let warning = '';
      if (request.unpack) {
        const sets = findArchiveSets(walk(job.dest));
        for (const set of sets) {
          const extractor = findExtractor(set.first.path);
          if (!extractor) { warning = 'Install 7-Zip to unpack this download.'; break; }
          this.set(job, { status: 'unpacking', detail: `Unpacking ${set.first.name}` });
          const out = await run(extractor.exe, extractor.args(path.dirname(set.first.path)), null, track);
          job.child = null;
          if (cancelled()) return;
          if (out.code !== 0) { warning = `Could not unpack ${set.first.name}. The archive is kept.`; continue; }
          if (request.deleteArchives) {
            for (const f of set.members) { try { fs.unlinkSync(f.path); } catch (e) {} }
          }
        }
      }

      let scan = null;
      if (request.scan !== false && ['games', 'software'].includes(job.kind)) {
        this.set(job, { status: 'scanning', detail: 'Virus scan with Windows Defender…' });
        scan = await virusScan(job.dest);
        if (cancelled()) return;
        if (scan.scanned && !scan.clean) warning = 'Windows Defender found a threat. Check Windows Security before opening anything.';
      }

      const files = walk(job.dest);
      const items = this.library().filter((i) => i.dir !== job.dest);
      items.unshift({
        id: `${Date.now()}-${job.id}`, title: job.title, kind: job.kind, dir: job.dest, sourceUrl: job.url,
        sizeBytes: files.reduce((sum, f) => sum + f.size, 0), addedAt: Date.now(),
        threat: !!(scan && scan.scanned && !scan.clean), scanned: !!(scan && scan.scanned), launchPath: ''
      });
      this.saveLibrary(items);
      this.set(job, { status: 'done', percent: 100, detail: warning || 'Ready in My Library', warning: !!warning });
      this.deps.toast(job.title, warning || 'Download finished.');
    } catch (e) {
      job.child = null;
      if (!cancelled()) this.set(job, { status: 'error', detail: e.message });
    } finally {
      if (job.attempt === attempt) job.child = null;
      this.pump();
    }
  }

  // ---------- install / play ----------
  files(id) {
    const item = this.item(id);
    if (!item) return { success: false, error: 'This item is no longer on disk.' };
    const files = walk(item.dir);
    const rank = (f) => (/^(setup|install)/i.test(f.name) ? 0 : /\.(msi|iso|apk)$/i.test(f.name) ? 1 : 2);
    const pick = (rx) => files.filter((f) => rx.test(f.name)).sort((a, b) => rank(a) - rank(b) || b.size - a.size);
    return {
      success: true,
      item,
      installers: pick(/^(setup|install).*\.exe$|\.(msi|iso|apk)$/i),
      programs: pick(/\.exe$/i).filter((f) => !/^(setup|install|unins|vcredist|vc_redist|dxsetup|dotnet|crashreport|unitycrash)/i.test(f.name)),
      videos: pick(/\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
      archives: files.filter((f) => ARCHIVE_PART.test(f.name)).length
    };
  }

  // Every launch is limited to files inside that library item's folder
  resolve(id, filePath) {
    const item = this.item(id);
    if (!item || !filePath || !isInside(item.dir, filePath) || !fs.existsSync(filePath)) return null;
    return { item, file: path.resolve(filePath) };
  }

  async install(id, filePath, { ignoreThreat = false } = {}) {
    const found = this.resolve(id, filePath);
    if (!found) return { success: false, error: 'File not found in this library item.' };
    const { item, file } = found;
    if (item.threat && !ignoreThreat) return { success: false, threat: true, error: 'Defender flagged this download.' };
    const ext = path.extname(file).toLowerCase();

    if (ext === '.iso') {
      if (process.platform !== 'win32') return { success: false, error: 'ISO mounting needs Windows.' };
      const quoted = file.replace(/'/g, "''");
      const res = await run('powershell', ['-NoProfile', '-Command',
        `$i = Mount-DiskImage -ImagePath '${quoted}' -PassThru; ($i | Get-Volume).DriveLetter`]);
      const letter = (res.output.match(/^\s*([A-Z])\s*$/m) || [])[1];
      if (res.code !== 0 || !letter) return { success: false, error: 'Could not mount the ISO.' };
      const root = `${letter}:\\`;
      const setup = walk(root, 0).find((f) => /^(setup|install|autorun).*\.exe$/i.test(f.name));
      await this.deps.shell.openPath(setup ? setup.path : root);
      return { success: true, message: setup ? `Mounted ${letter}: and started ${setup.name}` : `Mounted ${letter}:` };
    }

    if (ext === '.apk') {
      const local = process.env.LOCALAPPDATA || '';
      const adb = which([path.join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'), 'C:\\platform-tools\\adb.exe']) || 'adb';
      const res = await run(adb, ['install', '-r', file]);
      if (res.code === 0 && /Success/i.test(res.output)) return { success: true, message: 'Installed on your Android phone.' };
      return { success: false, error: res.code === -1 ? 'adb was not found. Install Android platform-tools, or copy the APK to your phone.' : res.output.trim().slice(-300) || 'Connect a phone with USB debugging enabled.' };
    }

    // openPath lets Windows show the administrator (UAC) prompt that installers need
    const error = await this.deps.shell.openPath(file);
    return error ? { success: false, error } : { success: true, message: `Started ${path.basename(file)}` };
  }

  async play(id, filePath) {
    const item = this.item(id);
    const target = filePath || (item && item.launchPath);
    const found = this.resolve(id, target);
    if (!found) return { success: false, error: 'Pick the program to launch first.' };
    const error = await this.deps.shell.openPath(found.file);
    if (error) return { success: false, error };
    this.updateItem(id, { launchPath: found.file, lastPlayed: Date.now() });
    return { success: true };
  }

  shortcut(id, filePath) {
    const found = this.resolve(id, filePath);
    if (!found || !/\.exe$/i.test(found.file)) return { success: false, error: 'Pick a program inside this item.' };
    const link = path.join(this.deps.app.getPath('desktop'), `${sanitizeName(found.item.title)}.lnk`);
    const ok = this.deps.shell.writeShortcutLink(link, { target: found.file, cwd: path.dirname(found.file), description: found.item.title });
    if (!ok) return { success: false, error: 'Windows refused to create the shortcut.' };
    this.updateItem(id, { launchPath: found.file });
    return { success: true };
  }

  // A game installed elsewhere (Program Files, D:\Games) can be linked so Play starts it
  link(id, exePath) {
    const item = this.item(id);
    if (!item || !exePath || !/\.(exe|lnk)$/i.test(exePath) || !fs.existsSync(exePath)) return { success: false };
    this.updateItem(id, { launchPath: exePath, linked: true });
    return { success: true };
  }

  async playLinked(id) {
    const item = this.item(id);
    if (!item || !item.linked) return this.play(id);
    const error = await this.deps.shell.openPath(item.launchPath);
    if (error) return { success: false, error };
    this.updateItem(id, { lastPlayed: Date.now() });
    return { success: true };
  }

  async remove(id, { deleteFiles = false } = {}) {
    const item = this.item(id);
    if (!item) return { success: false };
    if (deleteFiles) {
      try {
        await this.deps.shell.trashItem(item.dir);
      } catch (e) {
        return { success: false, error: `Could not move to Recycle Bin: ${e.message}` };
      }
    }
    this.saveLibrary(this.library().filter((i) => i.id !== id));
    return { success: true };
  }
}

module.exports = { DownloadManager, sanitizeName, isInside, findArchiveSets, walk, virusScan };
