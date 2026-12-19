const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
if (!process.env.ROMM_URL) {
  require('dotenv').config({ path: path.join(process.env.ROMM_LAUNCHER_HOME || process.cwd(), '.env'), quiet: true });
}

const api = axios.create();

api.interceptors.request.use((config) => {
  const baseUrl = (process.env.ROMM_URL || '').trim().replace(/\/$/, '');
  const token = (process.env.ROMM_TOKEN || '').trim();

  if (!baseUrl || !token) {
    return Promise.reject(
      new Error('RomM URL or API Token is not configured yet.')
    );
  }

  config.baseURL = `${baseUrl}/api`;
  config.headers = config.headers || {};
  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

function normalizeText(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

async function getCurrentUser() {
  const { data } = await api.get('/users/me');
  return data;
}

async function getPlatforms() {
  const { data } = await api.get('/platforms');
  return data;
}

async function getAllRoms() {
  const limit = 100;
  let offset = 0;
  let allItems = [];

  while (true) {
    const { data } = await api.get('/roms', { params: { limit, offset } });
    const items = Array.isArray(data) ? data : data.items || [];
    allItems = allItems.concat(items);

    const total = typeof data.total === 'number' ? data.total : null;
    if (items.length < limit || (total !== null && allItems.length >= total)) {
      break;
    }
    offset += limit;
  }

  return allItems.sort((a, b) => a.name.localeCompare(b.name));
}

async function searchRoms(query) {
  const items = await getAllRoms();
  const target = normalizeText(query);

  return items.filter(
    (rom) =>
      normalizeText(rom.name).includes(target) ||
      normalizeText(rom.fs_name).includes(target)
  );
}

async function getRom(romId) {
  const { data } = await api.get(`/roms/${romId}`);
  return data;
}

function getLibraryCachePath() {
  const cacheDir = path.resolve(
    process.env.CACHE_DIR || path.join(process.env.ROMM_LAUNCHER_HOME || path.join(__dirname, '..'), 'cache')
  );
  return path.join(cacheDir, 'library.json');
}

function computeLibrarySignature(snapshot) {
  const canonical = {
    username: snapshot.username || '',
    platforms: snapshot.platforms || [],
    collections: snapshot.collections || [],
    roms: snapshot.roms || [],
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex');
}

function readLibraryCache() {
  const cachePath = getLibraryCachePath();
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, 'utf8').trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      !Array.isArray(parsed.platforms) ||
      !Array.isArray(parsed.roms) ||
      !Array.isArray(parsed.collections)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeLibraryCache(snapshot) {
  const cachePath = getLibraryCachePath();
  const dir = path.dirname(cachePath);
  const tmpPath = `${cachePath}.tmp`;
  const payload = {
    version: 1,
    cachedAt: snapshot.cachedAt || new Date().toISOString(),
    signature: snapshot.signature || computeLibrarySignature(snapshot),
    username: snapshot.username || '',
    platforms: snapshot.platforms || [],
    collections: snapshot.collections || [],
    roms: snapshot.roms || [],
  };

  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmpPath, cachePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
  return payload;
}

module.exports = {
  getPlatforms,
  getAllRoms,
  searchRoms,
  getRom,
  getCurrentUser,
  getLibraryCachePath,
  computeLibrarySignature,
  readLibraryCache,
  writeLibraryCache,
  api,
};