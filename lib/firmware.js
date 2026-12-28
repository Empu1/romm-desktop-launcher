const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

function getSystemDir() {
  if (process.env.SYSTEM_PATH && process.env.SYSTEM_PATH.trim()) {
    return path.resolve(process.env.SYSTEM_PATH.trim());
  }
  if (process.env.RETROARCH_PATH && process.env.RETROARCH_PATH.trim()) {
    return path.join(path.dirname(path.resolve(process.env.RETROARCH_PATH.trim())), 'system');
  }
  return '';
}

function computeFileHash(filePath, algorithm) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash(algorithm).update(buf).digest('hex');
}

function isFirmwareFileValid(filePath, fw) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;

    if (
      typeof fw.file_size_bytes === 'number' &&
      Number.isFinite(fw.file_size_bytes) &&
      fw.file_size_bytes > 0 &&
      stat.size !== fw.file_size_bytes
    ) {
      return false;
    }

    const expectedSha1 =
      typeof fw.sha1_hash === 'string' ? fw.sha1_hash.trim().toLowerCase() : '';
    if (expectedSha1) {
      const actualSha1 = computeFileHash(filePath, 'sha1').toLowerCase();
      return actualSha1 === expectedSha1;
    }

    const expectedMd5 =
      typeof fw.md5_hash === 'string' ? fw.md5_hash.trim().toLowerCase() : '';
    if (expectedMd5) {
      const actualMd5 = computeFileHash(filePath, 'md5').toLowerCase();
      return actualMd5 === expectedMd5;
    }

    return true;
  } catch {
    return false;
  }
}

function formatAuthHint(status) {
  if (status === 401 || status === 403) {
    return ' (verify your RomM API token is valid and includes the firmware.read scope)';
  }
  return '';
}

async function syncFirmware(platformId, options = {}) {
  const log =
    typeof options.log === 'function'
      ? options.log
      : (msg) => console.warn(msg);
  const onProgress =
    typeof options.onProgress === 'function' ? options.onProgress : null;

  const result = {
    skipped: true,
    total: 0,
    downloaded: [],
    upToDate: [],
    failed: [],
    missingFromServer: [],
  };

  if (platformId === null || platformId === undefined || platformId === '') {
    return result;
  }

  const systemDir = getSystemDir();
  if (!systemDir) {
    log('[WARN] Firmware sync skipped: RetroArch path is not configured.');
    return result;
  }

  const baseUrl = (process.env.ROMM_URL || '').trim().replace(/\/$/, '');
  const token = (process.env.ROMM_TOKEN || '').trim();
  if (!baseUrl || !token) {
    log('[WARN] Firmware sync skipped: RomM URL or API token is not configured.');
    return result;
  }

  let firmwareList;
  try {
    const listUrl = `${baseUrl}/api/firmware?platform_id=${encodeURIComponent(platformId)}`;
    const res = await fetch(listUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      log(
        `[WARN] Firmware sync skipped for platform ${platformId}: RomM returned HTTP ${res.status}${formatAuthHint(res.status)}.`
      );
      return result;
    }
    const data = await res.json();
    firmwareList = Array.isArray(data) ? data : data?.items || [];
  } catch (err) {
    log(
      `[WARN] Firmware sync skipped for platform ${platformId}: ${err.message || err}.`
    );
    return result;
  }

  if (!Array.isArray(firmwareList) || firmwareList.length === 0) {
    return result;
  }

  result.skipped = false;
  result.total = firmwareList.length;

  const toDownload = [];
  for (const fw of firmwareList) {
    if (!fw || typeof fw.file_name !== 'string') continue;
    const safeName = path.basename(fw.file_name).trim();
    if (!safeName || safeName === '.' || safeName === '..') continue;

    if (fw.missing_from_fs === true) {
      result.missingFromServer.push(safeName);
      log(`[WARN] Firmware "${safeName}" is marked missing on RomM server; skipping.`);
      continue;
    }

    const destPath = path.join(systemDir, safeName);
    if (isFirmwareFileValid(destPath, fw)) {
      result.upToDate.push(safeName);
    } else {
      toDownload.push({ fw, safeName, destPath });
    }
  }

  if (toDownload.length === 0) {
    return result;
  }

  try {
    fs.mkdirSync(systemDir, { recursive: true });
  } catch (err) {
    log(`[WARN] Could not create RetroArch system directory "${systemDir}": ${err.message}`);
    result.failed.push(...toDownload.map((item) => item.safeName));
    return result;
  }

  for (let i = 0; i < toDownload.length; i++) {
    const { fw, safeName, destPath } = toDownload[i];
    const current = i + 1;
    const total = toDownload.length;

    if (onProgress) {
      onProgress({ current, total, fileName: safeName });
    }

    const tempPath = path.join(
      systemDir,
      `.tmp_fw_${fw.id}_${Date.now()}_${safeName}`
    );

    try {
      const downloadUrl = `${baseUrl}/api/firmware/${encodeURIComponent(fw.id)}/content/${encodeURIComponent(fw.file_name)}`;
      const res = await fetch(downloadUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        log(
          `[WARN] Failed to download firmware "${safeName}" (HTTP ${res.status})${formatAuthHint(res.status)}.`
        );
        result.failed.push(safeName);
        continue;
      }

      const fileStream = fs.createWriteStream(tempPath);
      await pipeline(Readable.fromWeb(res.body), fileStream);
      fs.renameSync(tempPath, destPath);
      result.downloaded.push(safeName);
      log(`[BIOS] Downloaded ${safeName} (${current}/${total}) -> ${destPath}`);
    } catch (err) {
      log(`[WARN] Failed to download firmware "${safeName}": ${err.message || err}.`);
      result.failed.push(safeName);
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
    }
  }

  return result;
}

module.exports = { syncFirmware, getSystemDir, isFirmwareFileValid };
