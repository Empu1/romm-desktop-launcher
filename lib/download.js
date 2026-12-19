const fs = require('fs');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');

const ARCADE_SLUGS = new Set(['arcade', 'neogeo', 'mame', 'fbneo', 'cps1', 'cps2', 'cps3']);

const PLAYABLE_EXTS = new Set([
  '.m3u',
  '.wad',
  '.rvz', '.wbfs', '.gcm', '.gcz', '.ciso',
  '.chd', '.cue', '.gdi', '.ccd', '.pbp', '.iso',
  '.sfc', '.smc', '.nes', '.fds',
  '.gb', '.gbc', '.gba',
  '.n64', '.z64', '.v64',
  '.nds', '.3ds', '.cia',
  '.md', '.gen', '.smd', '.sms', '.gg', '.32x',
  '.pce', '.sgx', '.vb', '.a26', '.a78', '.lnx', '.ngp', '.ngc', '.ws', '.wsc',
]);

const DISC_EXTS = new Set([
  '.chd', '.cue', '.gdi', '.ccd', '.iso', '.rvz', '.wbfs', '.gcm', '.gcz', '.pbp',
]);

function sanitizeName(name) {
  return (name || 'rom')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\.+$/, '')
    .trim() || 'rom';
}

function isZipFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 4) return false;
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  } catch {
    return false;
  }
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

function walkFiles(dir, baseDir = dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(baseDir, fullPath);
    if (entry.isDirectory()) {
      walkFiles(fullPath, baseDir, results);
    } else if (entry.isFile()) {
      results.push({ fullPath, relPath, name: entry.name });
    }
  }
  return results;
}

function resolveExtractedTarget(gameDir, playlistTitle) {
  const allFiles = walkFiles(gameDir);

  // Exclude anything inside a DLC subfolder (e.g. Mega Man 9/10 dlc/*.wad)
  const nonDlcFiles = allFiles.filter(
    (f) => !/(^|[\\/])dlc([\\/]|$)/i.test(f.relPath)
  );
  const candidates = nonDlcFiles.length > 0 ? nonDlcFiles : allFiles;

  // 1. Use an existing .m3u playlist if present
  const existingM3u = candidates.find(
    (f) => path.extname(f.name).toLowerCase() === '.m3u'
  );
  if (existingM3u) return existingM3u.fullPath;

  // 2. Collect playable ROM/disc files
  let playable = candidates.filter((f) =>
    PLAYABLE_EXTS.has(path.extname(f.name).toLowerCase())
  );

  // If .cue sheets are present, avoid treating companion .iso/.bin files as separate discs
  const hasCue = playable.some((f) => path.extname(f.name).toLowerCase() === '.cue');
  if (hasCue) {
    playable = playable.filter((f) => path.extname(f.name).toLowerCase() !== '.iso');
  }

  if (playable.length === 0) {
    throw new Error(`No playable ROM file found after extracting ${path.basename(gameDir)}`);
  }

  // 3. Multi-disc check: generate a unified .m3u playlist in natural disc order
  const discs = playable.filter((f) =>
    DISC_EXTS.has(path.extname(f.name).toLowerCase())
  );
  if (discs.length > 1) {
    discs.sort((a, b) =>
      a.relPath.localeCompare(b.relPath, undefined, {
        numeric: true,
        sensitivity: 'base',
      })
    );
    const m3uName = `${sanitizeName(playlistTitle)}.m3u`;
    const m3uPath = path.join(gameDir, m3uName);
    const m3uContent =
      discs.map((d) => d.relPath.replace(/\\/g, '/')).join('\n') + '\n';
    fs.writeFileSync(m3uPath, m3uContent, 'utf8');
    return m3uPath;
  }

  // 4. Single playable game file (e.g. main .wad alongside an ignored dlc/ folder)
  return playable[0].fullPath;
}

let downloadProgress = null;

function getDownloadProgress() {
  return downloadProgress;
}

async function streamDownload(url, token, destPath, onProgress) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Download failed (HTTP ${res.status}) for ${url}`);
  }

  const rawLength = res.headers.get('content-length');
  const parsedLength = rawLength ? Number(rawLength) : 0;
  const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;

  let bytesReceived = 0;
  let lastEmit = Date.now();
  let lastBytes = 0;
  let speedBps = 0;

  const emitProgress = (force = false) => {
    if (typeof onProgress !== 'function') return;
    const now = Date.now();
    const elapsedMs = now - lastEmit;
    if (!force && elapsedMs < 250) return;

    if (elapsedMs > 0) {
      speedBps = Math.max(0, Math.round(((bytesReceived - lastBytes) * 1000) / elapsedMs));
    }
    lastEmit = now;
    lastBytes = bytesReceived;

    const percent = totalBytes ? Math.min(100, Math.round((bytesReceived / totalBytes) * 100)) : null;
    onProgress({ bytesReceived, totalBytes, percent, speedBps });
  };

  const tracker = new Transform({
    transform(chunk, _encoding, callback) {
      bytesReceived += chunk.length;
      emitProgress(false);
      callback(null, chunk);
    },
  });

  emitProgress(true);
  const fileStream = fs.createWriteStream(destPath);
  await pipeline(Readable.fromWeb(res.body), tracker, fileStream);
  emitProgress(true);
}

async function downloadRom(rom) {
  const cacheDir = path.resolve(process.env.CACHE_DIR || './cache');
  if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });

  const baseUrl = (process.env.ROMM_URL || '').replace(/\/$/, '');
  const token = process.env.ROMM_TOKEN || '';

  const gameFile =
    rom.files?.find((f) => f.category === 'game' || !f.category) ||
    rom.files?.[0];
  const fileName = gameFile?.file_name || rom.fs_name;
  if (!fileName) {
    throw new Error(`ROM "${rom.name}" has no downloadable filename.`);
  }

  const folderLabel = sanitizeName(rom.fs_name || rom.name);
  const gameDir = path.join(cacheDir, `${rom.id}_${folderLabel}`);
  const directPath = path.join(cacheDir, sanitizeName(fileName));

  // 1. Check if an extracted multi-file folder already exists in cache
  if (fs.existsSync(gameDir) && fs.statSync(gameDir).isDirectory()) {
    return resolveExtractedTarget(gameDir, rom.name || rom.fs_name);
  }

  // 2. Check if a valid uncompressed (or single-file) ROM already exists in cache
  if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
    const ext = path.extname(directPath).toLowerCase();
    const isArcade = ARCADE_SLUGS.has((rom.platform_slug || '').toLowerCase());
    if (isArcade || ext === '.zip' || !isZipFile(directPath)) {
      return directPath;
    }
    // Clean up any legacy disguised ZIP (such as a raw multi-file .wad download)
    fs.unlinkSync(directPath);
  }

  // 3. Download to a temporary file first
  const tempDownload = path.join(
    cacheDir,
    `.tmp_${rom.id}_${Date.now()}.download`
  );

  const candidates = Array.from(
    new Set([fileName, rom.fs_name].filter(Boolean))
  );

  let downloaded = false;
  let lastErr = null;
  downloadProgress = {
    active: true,
    phase: 'downloading',
    romId: rom.id,
    romName: rom.name || rom.fs_name || '',
    bytesReceived: 0,
    totalBytes: null,
    percent: null,
    speedBps: 0,
  };

  try {
    for (const candidate of candidates) {
      const url = `${baseUrl}/api/roms/${rom.id}/content/${encodeURIComponent(candidate)}`;
      try {
        await streamDownload(url, token, tempDownload, (p) => {
          downloadProgress = {
            active: true,
            phase: 'downloading',
            romId: rom.id,
            romName: rom.name || rom.fs_name || '',
            ...p,
          };
        });
        downloaded = true;
        break;
      } catch (err) {
        lastErr = err;
        try {
          if (fs.existsSync(tempDownload)) fs.unlinkSync(tempDownload);
        } catch {}
      }
    }

    if (!downloaded) {
      throw lastErr || new Error(`Failed to download ${rom.name}`);
    }

    const isArcade = ARCADE_SLUGS.has((rom.platform_slug || '').toLowerCase());
    const isMultiFileEntry = Array.isArray(rom.files) && rom.files.length > 1;
    const archive = isZipFile(tempDownload);

    // Extract when RomM sent a ZIP stream for a multi-file folder or non-zipped ROM format
    if (archive && !isArcade && (isMultiFileEntry || path.extname(fileName).toLowerCase() !== '.zip')) {
      const tempZip = `${tempDownload}.zip`;
      fs.renameSync(tempDownload, tempZip);
      downloadProgress = {
        ...downloadProgress,
        active: true,
        phase: 'extracting',
        percent: null,
        speedBps: 0,
      };
      try {
        await extractZipWindows(tempZip, gameDir);
      } finally {
        try {
          if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip);
        } catch {}
      }
      return resolveExtractedTarget(gameDir, rom.name || rom.fs_name);
    }

    // Standard single-file ROM
    fs.renameSync(tempDownload, directPath);
    return directPath;
  } finally {
    downloadProgress = null;
  }
}

module.exports = { downloadRom, getDownloadProgress };