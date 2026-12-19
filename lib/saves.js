const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { api } = require('./romm');

const SAVE_EXTENSIONS = ['.srm', '.sav', '.dsv', '.mcr', '.eep', '.sra', '.fla'];

const CORE_FOLDER_FALLBACKS = {
  'mesen_libretro.dll': 'Mesen',
  'bsnes_libretro.dll': 'bsnes',
  'sameboy_libretro.dll': 'SameBoy',
  'mgba_libretro.dll': 'mGBA',
  'melondsds_libretro.dll': 'melonDS DS',
  'mupen64plus_next_libretro.dll': 'Mupen64Plus-Next',
  'swanstation_libretro.dll': 'SwanStation',
  'ppsspp_libretro.dll': 'PPSSPP',
  'genesis_plus_gx_libretro.dll': 'Genesis Plus GX',
  'picodrive_libretro.dll': 'PicoDrive',
  'mednafen_saturn_libretro.dll': 'Beetle Saturn',
  'flycast_libretro.dll': 'Flycast',
  'fbneo_libretro.dll': 'FinalBurn Neo',
};

function getRetroArchDir() {
  return path.dirname(path.resolve(process.env.RETROARCH_PATH));
}

function getSavesBaseDir() {
  if (process.env.SAVES_PATH) {
    return path.resolve(process.env.SAVES_PATH);
  }
  return path.join(getRetroArchDir(), 'saves');
}

function getCoreSubfolder(coreName) {
  if (!coreName) return null;

  const infoPath = path.join(
    getRetroArchDir(),
    'info',
    coreName.replace(/\.dll$/i, '.info')
  );
  if (fs.existsSync(infoPath)) {
    const infoText = fs.readFileSync(infoPath, 'utf8');
    const match = infoText.match(/^corename\s*=\s*"([^"]+)"/m);
    if (match) return match[1].trim();
  }

  return CORE_FOLDER_FALLBACKS[coreName.toLowerCase()] || null;
}

function isCoreSortingEnabled(coreFolder) {
  const savesDir = getSavesBaseDir();
  const cfgPath = path.join(getRetroArchDir(), 'retroarch.cfg');

  if (fs.existsSync(cfgPath)) {
    const cfgText = fs.readFileSync(cfgPath, 'utf8');
    const match = cfgText.match(/^sort_savefiles_enable\s*=\s*"(true|false)"/m);
    if (match) return match[1] === 'true';
  }

  return Boolean(coreFolder && fs.existsSync(path.join(savesDir, coreFolder)));
}

function getTargetSaveDir(coreName) {
  const savesDir = getSavesBaseDir();
  const coreFolder = getCoreSubfolder(coreName);

  if (coreFolder && isCoreSortingEnabled(coreFolder)) {
    const sortedDir = path.join(savesDir, coreFolder);
    if (!fs.existsSync(sortedDir)) fs.mkdirSync(sortedDir, { recursive: true });
    return sortedDir;
  }

  if (!fs.existsSync(savesDir)) fs.mkdirSync(savesDir, { recursive: true });
  return savesDir;
}

function findExistingLocalSave(romPath, coreName) {
  const savesDir = getSavesBaseDir();
  if (!fs.existsSync(savesDir)) return null;

  const baseName = path.parse(romPath).name;
  const candidateDirs = [];

  const coreFolder = getCoreSubfolder(coreName);
  if (coreFolder) candidateDirs.push(path.join(savesDir, coreFolder));
  candidateDirs.push(savesDir);

  for (const entry of fs.readdirSync(savesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const subDir = path.join(savesDir, entry.name);
      if (!candidateDirs.includes(subDir)) candidateDirs.push(subDir);
    }
  }

  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const ext of SAVE_EXTENSIONS) {
      const candidate = path.join(dir, `${baseName}${ext}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

function getFileHash(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function isBlankSave(buffer) {
  if (!buffer || buffer.length === 0) return true;
  return (
    buffer.every((byte) => byte === 0x00) ||
    buffer.every((byte) => byte === 0xff)
  );
}

async function pullSave(romId, romPath, coreName) {
  try {
    const { data } = await api.get('/saves', { params: { rom_id: romId } });
    const saves = Array.isArray(data) ? data : data.items || [];
    if (saves.length === 0) {
      console.log('No cloud save found on RomM.');
      return;
    }

    saves.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
    const latest = saves[0];

    const ext = path.extname(latest.file_name) || '.srm';
    const baseName = path.parse(romPath).name;
    const localSave =
      findExistingLocalSave(romPath, coreName) ||
      path.join(getTargetSaveDir(coreName), `${baseName}${ext}`);

    if (fs.existsSync(localSave)) {
      const localMtime = fs.statSync(localSave).mtimeMs;
      const remoteMtime = new Date(latest.updated_at).getTime();
      if (localMtime > remoteMtime + 2000) {
        console.log('Local save is newer than RomM—keeping local file.');
        return;
      }
    }

    const rawPath =
      latest.download_path ||
      `/api/saves/${latest.id}/content/${encodeURIComponent(latest.file_name)}`;
    const rootUrl = process.env.ROMM_URL.replace(/\/$/, '');
    const fullUrl = rawPath.startsWith('http')
      ? rawPath
      : `${rootUrl}${rawPath.startsWith('/') ? '' : '/'}${rawPath}`;

    const response = await axios.get(fullUrl, {
      headers: { Authorization: `Bearer ${process.env.ROMM_TOKEN}` },
      responseType: 'arraybuffer',
    });

    fs.writeFileSync(localSave, Buffer.from(response.data));
    console.log('Downloaded cloud save ->', localSave);
  } catch (err) {
    console.warn(
      'Could not pull save (continuing anyway):',
      err.response?.status || err.message
    );
  }
}

async function pushSave(romId, romPath, beforeHash, coreName) {
  const localSave = findExistingLocalSave(romPath, coreName);
  if (!localSave || !fs.existsSync(localSave)) {
    console.log('No save file created during this session.');
    return;
  }

  const fileBuffer = fs.readFileSync(localSave);
  if (isBlankSave(fileBuffer)) {
    console.log('Save file is blank/uninitialized—skipping upload.');
    return;
  }

  const afterHash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  if (beforeHash && afterHash === beforeHash) {
    console.log('Save file unchanged—skipping upload.');
    return;
  }

  try {
    const form = new FormData();
    const fileName = path.basename(localSave);
    form.append('saveFile', new Blob([fileBuffer]), fileName);

    const baseUrl = process.env.ROMM_URL.replace(/\/$/, '') + '/api';
    const res = await fetch(`${baseUrl}/saves?rom_id=${romId}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.ROMM_TOKEN}`,
      },
      body: form,
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`HTTP ${res.status}: ${text}`);
    }
    console.log('Uploaded updated save to RomM:', fileName);
  } catch (err) {
    console.error('Failed to upload save:', err.message);
  }
}

module.exports = { pullSave, pushSave, findExistingLocalSave, getFileHash };