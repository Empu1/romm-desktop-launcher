const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { spawn, execFile } = require('child_process');
const PORT = 4173;
const HOST = '127.0.0.1';
const APP_DATA = path.resolve(process.env.ROMM_LAUNCHER_HOME || __dirname);
const APP_VERSION = require('./package.json').version;
const PROBE_MODE = process.env.ROMM_LAUNCHER_PROBE === '1';
if (process.argv.includes('--open-browser-only')) {
  openAppWindow('http://' + HOST + ':' + PORT);
} else {
  startLauncher();
}

function startLauncher() {
require('dotenv').config({ path: path.join(APP_DATA, '.env'), quiet: true });

const {
  getPlatforms,
  getAllRoms,
  getRom,
  getCurrentUser,
  computeLibrarySignature,
  readLibraryCache,
  writeLibraryCache,
} = require('./lib/romm');
const { downloadRom, getDownloadProgress } = require('./lib/download');
const { syncFirmware } = require('./lib/firmware');
const { getCore, CORE_MAP } = require('./lib/cores');
const { launchRetroArch } = require('./lib/launch');
const {
  pullSave,
  pushSave,
  findExistingLocalSave,
  getFileHash,
} = require('./lib/saves');

const ENV_PATH = path.join(APP_DATA, '.env');
const PUBLIC_DIR = path.join(__dirname, 'public');
const LOG_PATH = path.join(APP_DATA, 'log.txt');
const BUILDBOT_CORES_URL =
  'https://buildbot.libretro.com/nightly/windows/x86_64/latest';
const BUILDBOT_INFO_URL =
  'https://buildbot.libretro.com/assets/frontend/info.zip';

let status = {
  state: 'idle', // idle | busy | error
  message: 'Ready',
  romId: null,
};

let activeSessionId = 0;
let shutdownTimer = null;
let shutdownWhenIdle = false;

function logLine(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    fs.appendFileSync(LOG_PATH, line, 'utf8');
  } catch {}
}

function setStatus(state, message, romId = null) {
  status = { state, message, romId };
  logLine(`[${state.toUpperCase()}] ${message}`);
}

function scheduleShutdown(delayMs = 1500) {
  if (shutdownTimer) clearTimeout(shutdownTimer);
  shutdownTimer = setTimeout(() => {
    if (status.state === 'busy') {
      shutdownWhenIdle = true;
    } else {
      process.exit(0);
    }
  }, delayMs);
}

function cancelScheduledShutdown() {
  shutdownWhenIdle = false;
  if (shutdownTimer) {
    clearTimeout(shutdownTimer);
    shutdownTimer = null;
  }
}

function sendJson(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function writeEnvFile(cfg) {
  const lines = [
    `ROMM_URL=${cfg.rommUrl}`,
    `ROMM_TOKEN=${cfg.rommToken}`,
    `RETROARCH_PATH=${cfg.retroarchPath}`,
    `CORES_PATH=${cfg.coresPath}`,
    `SAVES_PATH=${cfg.savesPath}`,
    `CACHE_DIR=${cfg.cacheDir}`,
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n') + '\n', 'utf8');

  process.env.ROMM_URL = cfg.rommUrl;
  process.env.ROMM_TOKEN = cfg.rommToken;
  process.env.RETROARCH_PATH = cfg.retroarchPath;
  process.env.CORES_PATH = cfg.coresPath;
  process.env.SAVES_PATH = cfg.savesPath;
  process.env.CACHE_DIR = cfg.cacheDir;
}

function getCoresDir() {
  if (process.env.CORES_PATH) return path.resolve(process.env.CORES_PATH);
  if (process.env.RETROARCH_PATH) {
    return path.join(path.dirname(path.resolve(process.env.RETROARCH_PATH)), 'cores');
  }
  return '';
}

function isCoreInstalled(coreName) {
  if (!coreName) return false;
  const coresDir = getCoresDir();
  if (!coresDir) return false;
  return fs.existsSync(path.join(coresDir, coreName));
}

async function fetchRommApiJson(apiPath) {
  const baseUrl = (process.env.ROMM_URL || '').replace(/\/$/, '');
  const token = process.env.ROMM_TOKEN || '';
  const res = await fetch(`${baseUrl}${apiPath}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`RomM API ${apiPath} returned HTTP ${res.status}`);
  }
  return res.json();
}

async function getCollectionsSafe() {
  const results = [];

  try {
    const raw = await fetchRommApiJson('/api/collections');
    const list = Array.isArray(raw) ? raw : raw?.items || [];
    for (const c of list) {
      let romIds = Array.isArray(c.rom_ids) ? c.rom_ids : null;
      if (!romIds) {
        try {
          const romsRes = await fetchRommApiJson(
            `/api/roms?collection_id=${encodeURIComponent(c.id)}&limit=1000`
          );
          const items = Array.isArray(romsRes) ? romsRes : romsRes?.items || [];
          romIds = items.map((r) => r.id);
        } catch {
          romIds = [];
        }
      }
      results.push({
        id: `col_${c.id}`,
        name: c.name,
        rom_ids: romIds,
      });
    }
  } catch (err) {
    logLine(`[WARN] Could not fetch /api/collections: ${err.message}`);
  }

  try {
    const rawSmart = await fetchRommApiJson('/api/collections/smart');
    const smartList = Array.isArray(rawSmart) ? rawSmart : rawSmart?.items || [];
    for (const sc of smartList) {
      let romIds = Array.isArray(sc.rom_ids) ? sc.rom_ids : null;
      if (!romIds) {
        try {
          const romsRes = await fetchRommApiJson(
            `/api/roms?smart_collection_id=${encodeURIComponent(sc.id)}&limit=1000`
          );
          const items = Array.isArray(romsRes) ? romsRes : romsRes?.items || [];
          romIds = items.map((r) => r.id);
        } catch {
          romIds = [];
        }
      }
      results.push({
        id: `smart_${sc.id}`,
        name: sc.name,
        rom_ids: romIds,
      });
    }
  } catch {}

  return results;
}

function extractZipWindows(zipPath, destDir) {
  if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
  const safeZip = zipPath.replace(/'/g, "''");
  const safeDest = destDir.replace(/'/g, "''");
  const cmd = `Expand-Archive -LiteralPath '${safeZip}' -DestinationPath '${safeDest}' -Force`;

  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', cmd],
      { windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.trim() || err.message));
        } else {
          resolve();
        }
      }
    );
  });
}

async function installCoreFromBuildbot(coreName) {
  const allowedCores = new Set(Object.values(CORE_MAP));
  if (
    !coreName ||
    !/^[a-zA-Z0-9_-]+_libretro\.dll$/.test(coreName) ||
    !allowedCores.has(coreName)
  ) {
    throw new Error(`Unsupported or unmapped core: ${coreName}`);
  }

  if (status.state === 'busy') {
    throw new Error('Another task is already running.');
  }

  const coresDir = getCoresDir();
  if (!coresDir) {
    throw new Error('RetroArch cores directory is not configured.');
  }

  const mySession = ++activeSessionId;
  const tempCoreZip = path.join(
    os.tmpdir(),
    `${coreName}-${Date.now()}.zip`
  );

  try {
    setStatus('busy', `Downloading ${coreName} from Libretro...`);
    const zipUrl = `${BUILDBOT_CORES_URL}/${encodeURIComponent(coreName)}.zip`;
    const res = await fetch(zipUrl);
    if (!res.ok) {
      throw new Error(`Libretro buildbot returned HTTP ${res.status} for ${coreName}`);
    }

    const arrayBuf = await res.arrayBuffer();
    fs.writeFileSync(tempCoreZip, Buffer.from(arrayBuf));
    await extractZipWindows(tempCoreZip, coresDir);

    if (!isCoreInstalled(coreName)) {
      throw new Error(`Extracted archive did not contain ${coreName}`);
    }

    const infoDir = path.join(path.dirname(coresDir), 'info');
    const infoFile = path.join(infoDir, coreName.replace(/\.dll$/i, '.info'));
    if (!fs.existsSync(infoFile)) {
      const tempInfoZip = path.join(
        os.tmpdir(),
        `libretro-info-${Date.now()}.zip`
      );
      try {
        if (activeSessionId === mySession) {
          setStatus('busy', 'Downloading core metadata (.info)...');
        }
        const infoRes = await fetch(BUILDBOT_INFO_URL);
        if (infoRes.ok) {
          const infoBuf = await infoRes.arrayBuffer();
          fs.writeFileSync(tempInfoZip, Buffer.from(infoBuf));
          await extractZipWindows(tempInfoZip, infoDir);
        }
      } catch (infoErr) {
        logLine(`[WARN] Could not fetch info.zip: ${infoErr.message}`);
      } finally {
        try {
          if (fs.existsSync(tempInfoZip)) fs.unlinkSync(tempInfoZip);
        } catch {}
      }
    }

    if (activeSessionId === mySession) {
      setStatus('idle', 'Ready', null);
    }
    if (shutdownWhenIdle) process.exit(0);
  } catch (err) {
    if (activeSessionId === mySession) {
      setStatus('error', err.message || `Failed to install ${coreName}`, null);
    }
    if (shutdownWhenIdle) process.exit(0);
    throw err;
  } finally {
    try {
      if (fs.existsSync(tempCoreZip)) fs.unlinkSync(tempCoreZip);
    } catch {}
  }
}

function isRomCached(rom) {
  const cacheDir = path.resolve(process.env.CACHE_DIR || './cache');
  if (!fs.existsSync(cacheDir)) return false;

  const gameFile =
    rom.files?.find((f) => f.category === 'game' || !f.category) ||
    rom.files?.[0];
  const filename = gameFile?.file_name || rom.fs_name;
  if (filename && fs.existsSync(path.join(cacheDir, filename))) {
    return true;
  }

  const entries = fs.readdirSync(cacheDir);
  if (entries.some((e) => e.startsWith(`${rom.id}_`))) {
    return true;
  }
  if (rom.fs_name && entries.some((e) => e.startsWith(`${rom.fs_name}.`))) {
    return true;
  }
  return false;
}

async function handlePlay(romId) {
  if (status.state === 'busy') {
    throw new Error('A game session is already running.');
  }

  const mySession = ++activeSessionId;

  try {
    setStatus('busy', 'Fetching game details...', romId);
    const rom = await getRom(romId);
    if (activeSessionId !== mySession) return;

    const core = getCore(rom);
    if (!core) {
      throw new Error(`No core mapped for platform "${rom.platform_slug}".`);
    }
    if (!isCoreInstalled(core)) {
      throw new Error(
        `Missing RetroArch core: ${core} (click Install Core on the game card)`
      );
    }

    setStatus('busy', `Downloading ${rom.name}...`, romId);
    const localPath = await downloadRom(rom);
    if (activeSessionId !== mySession) return;

    await syncFirmware(rom.platform_id, {
      log: (msg) => logLine(msg),
      onProgress: ({ current, total, fileName }) => {
        if (activeSessionId !== mySession) return;
        const label =
          total > 1
            ? `Downloading BIOS (${current}/${total}): ${fileName}...`
            : `Downloading BIOS: ${fileName}...`;
        setStatus('busy', label, romId);
      },
    });
    if (activeSessionId !== mySession) return;

    setStatus('busy', `Checking cloud saves for ${rom.name}...`, romId);
    await pullSave(rom.id, localPath, core);
    if (activeSessionId !== mySession) return;

    const existingSave = findExistingLocalSave(localPath, core);
    const beforeHash = getFileHash(existingSave);

    setStatus('busy', `Playing ${rom.name} in RetroArch...`, romId);
    await launchRetroArch(localPath, core);
    if (activeSessionId !== mySession) return;

    setStatus('busy', `Syncing save data to RomM...`, romId);
    await pushSave(rom.id, localPath, beforeHash, core);
    if (activeSessionId !== mySession) return;

    setStatus('idle', 'Ready', null);
    if (shutdownWhenIdle) process.exit(0);
  } catch (err) {
    if (activeSessionId === mySession) {
      const detail = err.response?.data?.detail;
      const msg =
        typeof detail === 'string'
          ? detail
          : detail
          ? JSON.stringify(detail)
          : err.message || 'Launch failed';
      setStatus('error', msg, null);
    }
    if (shutdownWhenIdle) process.exit(0);
    throw err;
  }
}

function browseRetroArchDialog() {
  return new Promise((resolve, reject) => {
    const psScript = `
      [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $owner = New-Object System.Windows.Forms.Form
      $owner.TopMost = $true
      $owner.StartPosition = 'CenterScreen'
      $owner.Size = New-Object System.Drawing.Size(0, 0)
      $owner.FormBorderStyle = 'None'
      $owner.Opacity = 0
      $owner.ControlBox = $false
      $owner.ShowInTaskbar = $false
      $dialog = New-Object System.Windows.Forms.OpenFileDialog
      $dialog.Title = 'Select retroarch.exe'
      $dialog.Filter = 'RetroArch (retroarch.exe)|retroarch.exe|Executable (*.exe)|*.exe'
      $dialog.FileName = 'retroarch.exe'
      $dialog.AutoUpgradeEnabled = $true
      try {
        $owner.Show()
        $owner.Activate()
        if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
          Write-Output $dialog.FileName
        }
      } finally {
        $owner.Dispose()
      }
    `;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    let settled = false;
    let stdout = '';
    let stderr = '';
    let child;
    let timeoutId;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (err) reject(err);
      else resolve(result);
    };

    try {
      child = spawn(
        'powershell.exe',
        ['-NoProfile', '-STA', '-EncodedCommand', encoded],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      );
    } catch (err) {
      finish(err);
      return;
    }

    timeoutId = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(new Error('File dialog timed out after 120 seconds.'));
    }, 120000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (err) => finish(err));
    child.once('close', (code) => {
      if (code !== 0) {
        finish(new Error(stderr.trim() || `File dialog exited with code ${code}`));
        return;
      }
      const selected = stdout.trim();
      finish(null, selected || null);
    });
  });
}

function resolveRommMediaPath(target) {
  if (!target || typeof target !== 'string') return '';
  const trimmed = target.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/')
  ) {
    return trimmed;
  }
  return `/assets/romm/resources/${trimmed}`;
}

function toProxyMediaUrl(target, fallback = '') {
  const resolved = resolveRommMediaPath(target);
  if (!resolved) return '';
  let url = `/api/proxy-media?path=${encodeURIComponent(resolved)}`;
  const resolvedFallback = resolveRommMediaPath(fallback);
  if (resolvedFallback && resolvedFallback !== resolved) {
    url += `&fallback=${encodeURIComponent(resolvedFallback)}`;
  }
  return url;
}

function normalizeStringList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        return String(item.name || item.rating || item.title || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function formatReleaseDate(raw) {
  if (!raw) return null;
  let d = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Timestamps < 1e10 are Unix seconds; >= 1e10 are milliseconds
    const ms = raw < 1e10 ? raw * 1000 : raw;
    d = new Date(ms);
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      const ms = num < 1e10 ? num * 1000 : num;
      d = new Date(ms);
    } else {
      d = new Date(trimmed);
    }
  }
  if (!d || Number.isNaN(d.getTime())) {
    return typeof raw === 'string' ? raw.trim() : null;
  }
  const month = MONTHS_SHORT[d.getUTCMonth()];
  const day = String(d.getUTCDate()).padStart(2, '0');
  const year = d.getUTCFullYear();
  return `${month} ${day}, ${year}`;
}

function cleanSummary(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/rnrn/g, '\n\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function buildRomDetails(r) {
  const meta = r.metadatum || r.metadata || {};
  const ss = r.ss_metadata || {};
  const core = getCore(r);
  const primaryCover =
    r.path_cover_large || r.path_cover_small || r.url_cover || '';
  const fallbackCover =
    primaryCover !== (r.url_cover || '') ? r.url_cover || '' : '';

  const pushUniqueMedia = (list, seen, target, fallback = '') => {
    const resolved = resolveRommMediaPath(target);
    if (!resolved || seen.has(resolved)) return;
    seen.add(resolved);
    list.push(toProxyMediaUrl(resolved, fallback));
  };

  // Screenshots
  const screenshots = [];
  const seenShots = new Set();
  const rawScreenshots = []
    .concat(Array.isArray(r.path_screenshots) ? r.path_screenshots : [])
    .concat(Array.isArray(r.url_screenshots) ? r.url_screenshots : [])
    .concat(Array.isArray(meta.screenshots) ? meta.screenshots : [])
    .concat(Array.isArray(r.screenshots) ? r.screenshots : []);
  for (const item of rawScreenshots) {
    const rawUrl =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object'
        ? item.url || item.path || ''
        : '';
    pushUniqueMedia(screenshots, seenShots, rawUrl);
  }
  if (ss.screenshot_url) pushUniqueMedia(screenshots, seenShots, ss.screenshot_url);
  if (ss.title_screen_path || ss.title_screen_url) {
    pushUniqueMedia(
      screenshots,
      seenShots,
      ss.title_screen_path || ss.title_screen_url,
      ss.title_screen_url || ''
    );
  }

  // Artwork
  const artwork = [];
  const seenArt = new Set();
  if (primaryCover) {
    pushUniqueMedia(artwork, seenArt, primaryCover, fallbackCover);
  }
  const ssArtPairs = [
    [ss.box2d_path, ss.box2d_url],
    [ss.box3d_path, ss.box3d_url],
    [ss.fanart_path, ss.fanart_url],
    [ss.fullbox_path, ss.fullbox_url],
    [ss.logo_path, ss.logo_url],
    [ss.marquee_path, ss.marquee_url],
    [ss.bezel_path, ss.bezel_url],
    [ss.miximage_path, ss.miximage_url],
    [ss.miximage_v2_path, ss.miximage_v2_url],
    [ss.box2d_back_path, ss.box2d_back_url],
    [ss.box2d_side_path, ss.box2d_side_url],
    [ss.physical_path, ss.physical_url],
    [null, ss.steamgrid_url],
  ];
  for (const [localPath, remoteUrl] of ssArtPairs) {
    if (localPath || remoteUrl) {
      pushUniqueMedia(artwork, seenArt, localPath || remoteUrl, remoteUrl || '');
    }
  }

  // Manuals
  const manuals = [];
  const seenManuals = new Set();
  if (r.path_manual) {
    pushUniqueMedia(manuals, seenManuals, r.path_manual, r.url_manual || '');
  } else if (r.url_manual) {
    pushUniqueMedia(manuals, seenManuals, r.url_manual);
  }
  if (Array.isArray(r.path_manuals)) {
    for (const m of r.path_manuals) {
      pushUniqueMedia(manuals, seenManuals, m);
    }
  }
  if (manuals.length === 0 && ss.manual_url) {
    pushUniqueMedia(manuals, seenManuals, ss.manual_url);
  }

  const playersRaw =
    meta.player_count ||
    meta.players ||
    r.player_count ||
    r.players ||
    (Array.isArray(meta.game_modes) ? meta.game_modes.join(', ') : '');

  return {
    id: r.id,
    title: r.name || r.fs_name || '',
    platform: r.platform_display_name || r.platform_name || r.platform_slug || '',
    platform_slug: r.platform_slug || '',
    cover: toProxyMediaUrl(primaryCover, fallbackCover),
    summary: cleanSummary(r.summary || meta.summary || ''),
    releaseDate: formatReleaseDate(
      meta.first_release_date ||
        r.first_release_date ||
        meta.release_date ||
        r.release_date
    ),
    players: playersRaw ? String(playersRaw) : '',
    genres: normalizeStringList(meta.genres || r.genres),
    developers: normalizeStringList(meta.developers || r.developers),
    publishers: normalizeStringList(meta.publishers || r.publishers),
    ageRatings: normalizeStringList(meta.age_ratings || r.age_ratings),
    screenshots,
    artwork,
    manuals,
    core,
    coreInstalled: isCoreInstalled(core),
    cached: isRomCached(r),
  };
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = reqUrl.pathname;

  if (pathname !== '/api/shutdown') {
    cancelScheduledShutdown();
  }

  try {
    if (req.method === 'GET' && pathname === '/') {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (req.method === 'GET' && pathname === '/library.js') {
      const script = fs.readFileSync(path.join(PUBLIC_DIR, 'library.js'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      return res.end(script);
    }

    if (req.method === 'GET' && pathname === '/api/launcher-health') {
      return sendJson(res, 200, {
        app: 'romm-desktop-launcher',
        version: APP_VERSION,
        pid: process.pid,
      });
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, {
        configured: Boolean(process.env.ROMM_URL && process.env.ROMM_TOKEN),
        rommUrl: process.env.ROMM_URL || 'https://empu-romm.duckdns.org',
        hasToken: Boolean(process.env.ROMM_TOKEN),
        retroarchPath:
          process.env.RETROARCH_PATH || 'C:\\RetroArch-Win64\\retroarch.exe',
        cacheDir: process.env.CACHE_DIR || './cache',
      });
    }

    if (req.method === 'POST' && pathname === '/api/config') {
      const body = await readBody(req);
      const rommUrl = (body.rommUrl || '').trim().replace(/\/$/, '');
      const rommToken =
        (body.rommToken || '').trim() || process.env.ROMM_TOKEN || '';
      const retroarchPath = (body.retroarchPath || '').trim();
      const cacheDir = (body.cacheDir || './cache').trim();

      if (!rommUrl || !rommToken || !retroarchPath) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Server URL, API Token, and RetroArch path are all required.',
        });
      }

      if (!fs.existsSync(retroarchPath)) {
        return sendJson(res, 400, {
          ok: false,
          error: `retroarch.exe not found at: ${retroarchPath}`,
        });
      }

      const raDir = path.dirname(path.resolve(retroarchPath));
      const coresPath = path.join(raDir, 'cores');
      const savesPath = path.join(raDir, 'saves');

      writeEnvFile({
        rommUrl,
        rommToken,
        retroarchPath,
        coresPath,
        savesPath,
        cacheDir,
      });

      let username = 'Connected';
      try {
        const user = await getCurrentUser();
        username = user.username || 'Connected';
      } catch {
        await getPlatforms();
      }

      return sendJson(res, 200, { ok: true, username });
    }

    if (req.method === 'GET' && pathname === '/api/library') {
      const forceRefresh = reqUrl.searchParams.get('refresh') === '1';
      const enrichRoms = (list) =>
        list.map((r) => {
          const core = getCore(r);
          return {
            ...r,
            core,
            coreInstalled: isCoreInstalled(core),
            cached: isRomCached(r),
          };
        });

      const cached = readLibraryCache();
      if (!forceRefresh && cached) {
        return sendJson(res, 200, {
          platforms: cached.platforms,
          roms: enrichRoms(cached.roms),
          collections: cached.collections,
          username: cached.username || '',
          fromCache: true,
          cachedAt: cached.cachedAt || null,
          changed: false,
        });
      }

      const [rawPlatforms, rawRoms, collections] = await Promise.all([
        getPlatforms(),
        getAllRoms(),
        getCollectionsSafe(),
      ]);

      let username = '';
      try {
        const user = await getCurrentUser();
        username = user.username || '';
      } catch {}

      const platforms = (Array.isArray(rawPlatforms) ? rawPlatforms : []).map(
        (p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
        })
      );

      const leanRoms = rawRoms.map((r) => {
        const primaryCover =
          r.path_cover_large || r.path_cover_small || r.url_cover || '';
        const fallbackCover =
          primaryCover !== (r.url_cover || '') ? r.url_cover || '' : '';
        return {
          id: r.id,
          name: r.name,
          fs_name: r.fs_name,
          platform_id: r.platform_id,
          platform_slug: r.platform_slug,
          platform_name: r.platform_display_name || r.platform_slug,
          cover: primaryCover,
          coverFallback: fallbackCover,
        };
      });

      const snapshot = {
        cachedAt: new Date().toISOString(),
        username,
        platforms,
        collections,
        roms: leanRoms,
      };
      snapshot.signature = computeLibrarySignature(snapshot);

      const changed = !cached || cached.signature !== snapshot.signature;
      if (changed) {
        try {
          writeLibraryCache(snapshot);
        } catch (err) {
          logLine(`[WARN] Could not write library cache: ${err.message}`);
        }
      }

      return sendJson(res, 200, {
        platforms,
        roms: enrichRoms(leanRoms),
        collections,
        username,
        fromCache: false,
        cachedAt: changed ? snapshot.cachedAt : cached.cachedAt || snapshot.cachedAt,
        changed,
      });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/rom/')) {
      const romId = pathname.slice('/api/rom/'.length);
      if (!romId || romId.includes('/')) {
        return sendJson(res, 400, { error: 'Invalid ROM ID' });
      }
      const rom = await getRom(romId);
      return sendJson(res, 200, buildRomDetails(rom));
    }

    if (
      req.method === 'GET' &&
      (pathname === '/api/cover' || pathname === '/api/proxy-media')
    ) {
      const candidates = [
        reqUrl.searchParams.get('path') || '',
        reqUrl.searchParams.get('url') || '',
        reqUrl.searchParams.get('fallback') || '',
      ].filter(Boolean);

      if (candidates.length === 0) {
        res.writeHead(404);
        return res.end();
      }

      const baseUrl = (process.env.ROMM_URL || '').replace(/\/$/, '');

      for (const rawTarget of candidates) {
        const target = resolveRommMediaPath(rawTarget);
        let fullUrl;
        if (target.startsWith('//')) {
          fullUrl = `https:${target}`;
        } else if (target.startsWith('http')) {
          fullUrl = target;
        } else {
          fullUrl = `${baseUrl}${target.startsWith('/') ? '' : '/'}${target}`;
        }

        const headers = {};
        if (fullUrl.startsWith(baseUrl) && process.env.ROMM_TOKEN) {
          headers.Authorization = `Bearer ${process.env.ROMM_TOKEN}`;
        }

        try {
          const mediaRes = await fetch(fullUrl, { headers });
          if (mediaRes.ok) {
            const contentType =
              mediaRes.headers.get('content-type') || 'application/octet-stream';
            const arrayBuf = await mediaRes.arrayBuffer();
            const respHeaders = {
              'Content-Type': contentType,
              'Cache-Control': 'public, max-age=86400',
            };
            if (contentType.includes('pdf')) {
              respHeaders['Content-Disposition'] = 'inline';
            }
            res.writeHead(200, respHeaders);
            return res.end(Buffer.from(arrayBuf));
          }
        } catch {}
      }

      res.writeHead(404);
      return res.end();
    }

    if (req.method === 'POST' && pathname === '/api/browse-retroarch') {
      const selectedPath = await browseRetroArchDialog();
      return sendJson(res, 200, { path: selectedPath });
    }

    if (req.method === 'POST' && pathname === '/api/install-core') {
      const body = await readBody(req);
      const core = (body.core || '').trim();
      installCoreFromBuildbot(core).catch(() => {});
      return sendJson(res, 202, { ok: true });
    }

    if (req.method === 'POST' && pathname.startsWith('/api/play/')) {
      const romId = pathname.split('/').pop();
      handlePlay(romId).catch(() => {});
      return sendJson(res, 202, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/clear-error') {
      if (status.state === 'error') setStatus('idle', 'Ready', null);
      return sendJson(res, 200, status);
    }

    if (req.method === 'POST' && pathname === '/api/reset-status') {
      activeSessionId++;
      setStatus('idle', 'Ready', null);
      return sendJson(res, 200, status);
    }

    if (req.method === 'GET' && pathname === '/api/download-progress') {
      return sendJson(res, 200, getDownloadProgress() || { active: false });
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      return sendJson(res, 200, status);
    }

    if (req.method === 'POST' && pathname === '/api/shutdown') {
      const force = reqUrl.searchParams.get('force') === '1';
      sendJson(res, 200, { ok: true });
      if (force) {
        setTimeout(() => process.exit(0), 150);
      } else {
        scheduleShutdown(1500);
      }
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  } catch (err) {
    const detail = err.response?.data?.detail;
    const message =
      typeof detail === 'string'
        ? detail
        : detail
        ? JSON.stringify(detail)
        : err.message || 'Server error';
    logLine(`[HTTP 500] ${message}`);
    sendJson(res, 500, { error: message });
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !PROBE_MODE) {
    openAppWindow(`http://${HOST}:${PORT}`);
    process.exit(0);
  }
  logLine(`[SERVER ERROR] ${err.message}`);
  process.exit(1);
});

function syncShortcutIcon() {
  const lnkPath = path.join(APP_DATA, 'RomM Launcher.lnk');
  const icoPath = path.join(APP_DATA, 'public', 'icon.ico');
  if (!fs.existsSync(lnkPath) || !fs.existsSync(icoPath)) return;

  const safeLnk = lnkPath.replace(/'/g, "''");
  const safeIco = icoPath.replace(/'/g, "''");
  const ps = `
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut('${safeLnk}')
    if ($s.IconLocation -ne '${safeIco},0') {
      $s.IconLocation = '${safeIco},0'
      $s.Save()
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class ShellRefresh { [DllImport("shell32.dll")] public static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2); }'
      [ShellRefresh]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
    }
  `;
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');

  const helper = spawn(
    'powershell.exe',
    ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { stdio: 'ignore', windowsHide: true }
  );
  helper.unref();
}

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  logLine(`RomM Desktop Launcher listening at ${url}`);
  if (!PROBE_MODE) syncShortcutIcon();
  if (!PROBE_MODE && !process.argv.includes('--no-browser')) {
    openAppWindow(url);
  }
});
}

function maximizeBrowserWindow(waitForExit = false) {
  const psScript = `
    Add-Type -TypeDefinition '
      using System;
      using System.Runtime.InteropServices;
      public class Win32Window {
        [DllImport("user32.dll")]
        public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")]
        public static extern bool IsZoomed(IntPtr hWnd);
      }
    '
    for ($i = 0; $i -lt 40; $i++) {
      $proc = Get-Process msedge -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*RomM Desktop Launcher*' } |
        Select-Object -First 1
      if ($proc) {
        $h = $proc.MainWindowHandle
        if (-not [Win32Window]::IsZoomed($h)) {
          [Win32Window]::ShowWindowAsync($h, 3) | Out-Null
        }
        break
      }
      Start-Sleep -Milliseconds 150
    }
  `;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const helper = spawn(
    'powershell.exe',
    ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { stdio: 'ignore', windowsHide: true }
  );
  if (!waitForExit) {
    helper.unref();
  }
}

function openAppWindow(url) {
  const edgePaths = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const edgeExe = edgePaths.find((p) => fs.existsSync(p));

  if (edgeExe) {
    const child = spawn(edgeExe, [`--app=${url}`, '--start-maximized'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    maximizeBrowserWindow(process.argv.includes('--open-browser-only'));
  } else {
    spawn('cmd', ['/c', 'start', '', '/max', url], {
      detached: true,
      stdio: 'ignore',
    }).unref();
  }
}
