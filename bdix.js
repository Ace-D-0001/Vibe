// Bangladesh BDIX server directory, smart probing and One-Tap Setup.
const net = require('net');

// Built-in servers ANTI already shipped with (specific category folders).
const g = (group) => (category, id, name, url) => ({ id, name, group, category, url });
const sam = g('Sam Online (DhakaFlix)');
const ftpbd = g('FTPBD');
const circle = g('Circle FTP');
const icc = g('ICC FTP');
const other = g('Other BDIX');
const S = 'http://172.16.50.';

const BDIX_FTP_CATALOG = [
  sam('movies', 'sam-english-movies', 'English Movies', `${S}7/DHAKA-FLIX-7/English%20Movies/`),
  sam('movies', 'sam-english-1080p', 'English Movies (1080p)', `${S}14/DHAKA-FLIX-14/English%20Movies%20%281080p%29/`),
  sam('movies', 'sam-imdb-top250', 'IMDb Top-250 Movies', `${S}14/DHAKA-FLIX-14/IMDb%20Top-250%20Movies/`),
  sam('movies', 'sam-hindi-movies', 'Hindi Movies', `${S}14/DHAKA-FLIX-14/Hindi%20Movies/`),
  sam('movies', 'sam-south-dubbed', 'South-Movie Hindi Dubbed', `${S}14/DHAKA-FLIX-14/SOUTH%20INDIAN%20MOVIES/Hindi%20Dubbed/`),
  sam('movies', 'sam-south-movies', 'South Indian Movies', `${S}14/DHAKA-FLIX-14/SOUTH%20INDIAN%20MOVIES/South%20Movies/`),
  sam('movies', 'sam-foreign-movies', 'Foreign Movies', `${S}7/DHAKA-FLIX-7/Foreign%20Language%20Movies/`),
  sam('movies', 'sam-kolkata-bangla', 'Kolkata Bangla Movies', `${S}7/DHAKA-FLIX-7/Kolkata%20Bangla%20Movies/`),
  sam('movies', 'sam-animation-movies', 'Animation Movies', `${S}14/DHAKA-FLIX-14/Animation%20Movies/`),
  sam('movies', 'sam-animation-1080p', 'Animation Movies (1080p)', `${S}14/DHAKA-FLIX-14/Animation%20Movies%20%281080p%29/`),
  sam('movies', 'sam-3d-movies', '3D Movies', `${S}7/DHAKA-FLIX-7/3D%20Movies/`),
  sam('series', 'sam-tv-web-series', 'TV & WEB Series', `${S}12/DHAKA-FLIX-12/TV-WEB-Series/`),
  sam('series', 'sam-korean-series', 'Korean TV & WEB Series', `${S}14/DHAKA-FLIX-14/KOREAN%20TV%20%26%20WEB%20Series/`),
  sam('series', 'sam-cartoon-anime', 'Cartoon & Anime TV Series', `${S}10/DHAKA-FLIX-10/Anime%20%26%20Cartoon%20TV%20Series/`),
  sam('series', 'sam-documentary', 'Documentary', `${S}10/DHAKA-FLIX-10/Documentary/`),
  sam('series', 'sam-wwe-aew', 'WWE & AEW Wrestling', `${S}10/DHAKA-FLIX-10/WWE%20%26%20AEW%20Wrestling/`),
  sam('series', 'sam-awards-shows', 'Awards & TV Shows', `${S}10/DHAKA-FLIX-10/Awards%20%26%20TV%20Shows/`),
  sam('games', 'sam-pc-games', 'PC Games', `${S}8/DHAKA-FLIX-8/PC%20Games/`),
  sam('games', 'sam-android-games', 'Android Games', `${S}8/DHAKA-FLIX-8/Android%20Games/`),
  sam('games', 'sam-console-games', 'Console Games', `${S}8/DHAKA-FLIX-8/Console%20Games/`),
  sam('software', 'sam-software', 'Software', `${S}8/DHAKA-FLIX-8/Software/`),
  sam('software', 'sam-tutorials', 'Tutorial & Training', `${S}10/DHAKA-FLIX-10/Tutorial/`),
  sam('mixed', 'sam-main', 'Sam Online (Main)', 'http://172.16.50.4/'),

  ftpbd('series', 'ftpbd-tv-series', 'English & Foreign TV Series', 'https://server4.ftpbd.net/FTP-4/English-Foreign-TV-Series/'),
  ftpbd('series', 'ftpbd-ftp4', 'FTP-4 (All Series)', 'https://server4.ftpbd.net/FTP-4/'),
  ftpbd('mixed', 'ftpbd-ftp1', 'FTP-1', 'http://server1.ftpbd.net/FTP-1/'),
  ftpbd('movies', 'ftpbd-ftp2', 'FTP-2 (English & Foreign Movies)', 'http://server2.ftpbd.net/FTP-2/'),
  ftpbd('movies', 'ftpbd-ftp3', 'FTP-3 (Hindi, Bangla & South)', 'http://server3.ftpbd.net/FTP-3/'),
  ftpbd('mixed', 'ftpbd-ftp5', 'FTP-5 (Games, Software & Anime)', 'http://server5.ftpbd.net/FTP-5/'),

  circle('mixed', 'circleftp-main', 'Circle FTP (Main)', 'http://circleftp.net/'),
  circle('mixed', 'circleftp-ftp2', 'Circle FTP 2', 'http://ftp2.circleftp.net/'),
  circle('mixed', 'circleftp-hd', 'Circle HD', 'http://hd.circleftp.net/'),
  circle('mixed', 'circleftp-ftp', 'Circle FTP (ftp)', 'http://ftp.circleftp.net/'),
  circle('mixed', 'circleftp-index', 'Circle FTP Index', 'http://index.circleftp.net/'),
  circle('mixed', 'circleftp-index1', 'Circle FTP Node 1', 'http://index1.circleftp.net/'),
  circle('mixed', 'circleftp-emby', 'Circle FTP Media', 'http://new.circleftp.net/'),
  circle('mixed', 'circleftp-local', 'Circle FTP Local (15.1.1.1)', 'http://15.1.1.1/'),

  icc('mixed', 'icc-ftp', 'ICC FTP', 'http://10.16.100.244/'),
  icc('mixed', 'icc-ftps10', 'ICC FTP s10', 'http://10.16.100.202/ftps10/'),
  icc('mixed', 'icc-ftps3', 'ICC FTP s3', 'http://10.16.100.206/ftps3/'),

  // Publicly listed by community directories; which ones answer depends on your ISP.
  ...[
    ['discovery-cds1', 'Discovery FTP (CDS1)', 'http://cds1.discoveryftp.net/'],
    ['discovery-cds2', 'Discovery FTP (CDS2)', 'http://cds2.discoveryftp.net/'],
    ['discovery-ip', 'Discovery FTP (IP)', 'http://16.10.100.244/'],
    ['crazyctg-ftp', 'Showtime / CrazyCTG (10.100.100.10)', 'http://10.100.100.10/'],
    ['khulnaflix', 'KhulnaFlix (Cogent)', 'http://103.153.175.254/'],
    ['khulnaflix-2', 'KhulnaFlix (alt)', 'http://103.153.175.25/'],
    ['naturalbd', 'NaturalBD', 'http://103.43.148.68/'],
    ['ctgmovies', 'CTG Movies', 'http://103.109.92.178/'],
    ['timepassbd', 'TimepassBD', 'http://103.200.36.250/'],
    ['citycloud', 'Citycom CityCloud', 'http://103.204.244.70/'],
    ['nagordola', 'Carnival / Nagordola', 'http://103.106.238.74/'],
    ['ebox-live', 'E-BOX (Exord Online)', 'http://103.49.168.107/'],
    ['dhakamovie-ip', 'Antaranga DhakaMovie', 'http://103.237.37.181/'],
    ['dhakamovie', 'DhakaMovie', 'http://dhakamovie.com/'],
    ['wow-moviezone', 'WOW Movie Zone', 'http://172.27.27.83/'],
    ['stargate', 'Stargate StarplexBD', 'http://172.27.27.1/'],
    ['amberit', 'AmberIT FTP', 'http://202.4.96.121/'],
    ['triangle', 'Triangle (Elaach)', 'http://www.triangle.com.bd/'],
    ['race-ftp', 'Race Online', 'http://59.152.101.198/'],
    ['surzomama', 'Surzomama (Sun Online)', 'http://103.85.235.254/'],
    ['mazeda', 'Mazeda Network', 'http://172.22.22.100/'],
    ['btcl', 'BTCL BDIX', 'http://172.16.29.28/'],
    ['level3', 'Level3 Carrier', 'http://172.16.50.2/'],
    ['inspire', 'Inspire IHUB', 'http://inspirebroadband.net/'],
    ['ihub', 'iHub Live', 'http://ihub.live/'],
    ['neonbadda', 'Neon Badda', 'http://ftp.neonbadda.bd/'],
    ['jatrabari', 'Jatrabari Media', 'http://jatrabari.com/'],
    ['dfnbd', 'Dhaka Fiber Net', 'http://media.dfnbd.net/'],
    ['alphamedia', 'Alpha Media Zone', 'http://ftp.alphamediazone.com/'],
    ['bot-tola', 'BOT-TOLA Cyber Net', 'http://10.1.1.1/'],
    ['ekushe', 'Ekushe Net', 'http://10.100.100.2/'],
    ['bengal', 'Bengal Broadband', 'http://124.6.236.254/ftpdata1/'],
    ['sarker', 'Sarker Net', 'http://100.100.100.2/'],
    ['ftpbd-ip8', 'FTPBD node 103.58.73.8', 'http://103.58.73.8/'],
    ['ftpbd-ip9', 'FTPBD node 103.58.73.9', 'http://103.58.73.9/']
  ].map(([id, name, url]) => other('mixed', id, name, url))
];

function lastSegment(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return decodeURIComponent(parts[parts.length - 1] || '');
  } catch (e) {
    return '';
  }
}

// Which shelf a folder belongs on. Returns 'mixed' when the name says nothing.
function categorize(name, url = '') {
  const test = (t) => {
    if (/game|repack|console|xbox|playstation|\bps[2345]\b|nintendo/i.test(t)) return 'games';
    if (/software|\bsoft\b|\bapps?\b|tutorial|training|utilit|e-?book|windows|office/i.test(t)) return 'software';
    if (/series|\btv\b|season|anime|cartoon|drama|wwe|documentar|\bshows?\b/i.test(t)) return 'series';
    if (/movie|film|bollywood|hollywood|hindi|english|bangla|south|dubbed|imdb|\b3d\b|1080|720|\b4k\b|cinema/i.test(t)) return 'movies';
    return '';
  };
  return test(String(name || '')) || test(lastSegment(url)) || 'mixed';
}

// Minimal anonymous FTP check: banner, USER, PASS.
function probeFtp(rawUrl, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(rawUrl); } catch (e) { return resolve({ online: false, error: 'Invalid URL', url: rawUrl }); }
    const start = Date.now();
    const user = decodeURIComponent(u.username || 'anonymous');
    const pass = decodeURIComponent(u.password || 'anonymous');
    const sock = net.connect({ host: u.hostname, port: Number(u.port) || 21 });
    let buf = '';
    let stage = 0;
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ url: rawUrl, protocol: 'ftp', latencyMs: Date.now() - start, ftpHost: u.hostname, ftpPort: Number(u.port) || 21, ftpUser: user, ftpPass: pass, ...res });
    };
    sock.setTimeout(timeoutMs, () => finish({ online: false, error: 'Timed out' }));
    sock.on('error', (e) => finish({ online: false, error: e.code || e.message }));
    sock.on('close', () => finish({ online: false, error: 'Connection closed' }));
    sock.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/^(\d{3}) .*$/m);
      if (!m) return;
      const code = m[1];
      buf = '';
      if (stage === 0 && code === '220') { stage = 1; sock.write(`USER ${user}\r\n`); }
      else if (stage === 1 && code === '331') { stage = 2; sock.write(`PASS ${pass}\r\n`); }
      else if (code === '230') finish({ online: true, mountable: true });
      else if (code === '530' || code === '421') finish({ online: true, mountable: false, authRequired: true, error: 'Login required' });
      else finish({ online: false, error: `FTP reply ${code}` });
    });
  });
}

const COMMON_PATHS = ['ftp/', 'data/', 'Data/', 'files/', 'ftpdata1/', 'movies/', 'Movies/'];

// Accepts "172.16.50.4", "server.net:8080/path", "ftp://host" ... and finds what actually works.
async function smartProbe(helper, input, timeoutMs = 3500) {
  let text = String(input || '').trim();
  if (!text) return { online: false, error: 'Empty address', url: '' };
  const name = text.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '').replace(/^.*@/, '');
  const base = { id: safeName(name), name, group: 'My Saved Servers' };

  if (/^ftp:\/\//i.test(text)) return { ...base, ...(await probeFtp(text, timeoutMs)), category: 'mixed' };

  let candidates;
  if (/^https?:\/\//i.test(text)) {
    candidates = [text];
  } else {
    const hasPort = /^[^/]+:\d+/.test(text);
    candidates = [`http://${text}`, `https://${text}`];
    if (!hasPort) {
      const [host, ...rest] = text.split('/');
      candidates.push(`http://${host}:8080/${rest.join('/')}`);
    }
  }
  const withSlash = (u) => {
    try {
      const x = new URL(u);
      if (!x.pathname.endsWith('/')) x.pathname += '/';
      return x.href;
    } catch (e) { return u; }
  };

  const results = await Promise.all(candidates.map((url) => helper.probeHttpServer({ ...base, url: withSlash(url) }, timeoutMs)));
  let best = results.find((r) => r.online && r.mountable) || null;

  if (!best) {
    const reachable = results.find((r) => r.online);
    if (reachable) {
      const root = new URL(reachable.finalUrl || reachable.url).origin + '/';
      const tries = await Promise.all(COMMON_PATHS.map((p) => helper.probeHttpServer({ ...base, url: root + p, skipSsl: reachable.skipSsl }, timeoutMs)));
      best = tries.find((r) => r.online && r.mountable) || reachable;
    }
  }
  if (!best && !/^https?:\/\//i.test(text)) {
    const ftp = await probeFtp(`ftp://${text}`, timeoutMs);
    if (ftp.online) best = { ...base, ...ftp };
  }
  best = best || results[0];
  return { ...best, url: best.finalUrl || best.url, category: categorize(best.name, best.finalUrl || best.url) };
}

function safeName(text) {
  return String(text || 'server').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

// Probe the whole directory and register every working server as an rclone remote.
async function oneTapSetup(helper, onProgress = () => {}) {
  const custom = helper.getCustomFtpServers();
  const seen = new Set(custom.map((s) => s.url));
  const all = [...custom, ...BDIX_FTP_CATALOG.filter((s) => !seen.has(s.url))];
  let checked = 0;
  let found = 0;

  const results = await mapLimit(all, 16, async (entry) => {
    const res = /^ftp:/i.test(entry.url)
      ? { ...entry, ...(await probeFtp(entry.url)) }
      : await helper.probeHttpServer(entry, 3500);
    checked++;
    if (res.online && res.mountable) found++;
    onProgress({ checked, total: all.length, found, name: entry.name });
    return res;
  });

  const ready = results.filter((r) => r.online && r.mountable && !r.authRequired);
  const added = await helper.addServerRemotes(ready);
  helper.saveScanResults(results);
  return {
    total: all.length,
    online: results.filter((r) => r.online).length,
    ready: ready.length,
    added: added.added,
    existing: added.existing,
    results
  };
}

module.exports = { BDIX_FTP_CATALOG, categorize, smartProbe, probeFtp, oneTapSetup, mapLimit, safeName };
