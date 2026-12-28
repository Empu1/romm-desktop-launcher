const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const { syncFirmware, isFirmwareFileValid } = require('../lib/firmware');

function sha1(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'romm-fw-test-'));
  const retroarchPath = path.join(dir, 'retroarch.exe');
  const systemDir = path.join(dir, 'system');
  return { dir, retroarchPath, systemDir };
}

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

let savedEnv;
let tempDirs;

beforeEach(() => {
  savedEnv = {
    ROMM_URL: process.env.ROMM_URL,
    ROMM_TOKEN: process.env.ROMM_TOKEN,
    RETROARCH_PATH: process.env.RETROARCH_PATH,
    SYSTEM_PATH: process.env.SYSTEM_PATH,
  };
  delete process.env.SYSTEM_PATH;
  tempDirs = [];
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of tempDirs) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('skips silently when platform has no firmware files on RomM', async () => {
  const { dir, retroarchPath, systemDir } = createTempEnv();
  tempDirs.push(dir);
  const requests = [];
  const mock = await startMockServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([]));
  });

  try {
    process.env.ROMM_URL = mock.url;
    process.env.ROMM_TOKEN = 'test-token';
    process.env.RETROARCH_PATH = retroarchPath;

    const progress = [];
    const logs = [];
    const result = await syncFirmware(42, {
      onProgress: (p) => progress.push(p),
      log: (m) => logs.push(m),
    });

    assert.equal(result.skipped, true);
    assert.equal(result.total, 0);
    assert.deepEqual(progress, []);
    assert.deepEqual(logs, []);
    assert.equal(fs.existsSync(systemDir), false);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/firmware?platform_id=42');
    assert.equal(requests[0].auth, 'Bearer test-token');
  } finally {
    await mock.close();
  }
});

test('downloads single missing firmware file with bearer auth', async () => {
  const { dir, retroarchPath, systemDir } = createTempEnv();
  tempDirs.push(dir);
  const biosData = Buffer.from('gba-bios-bytes-12345');
  const requests = [];

  const mock = await startMockServer((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization });
    if (req.url === '/api/firmware?platform_id=7') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 101,
            platform_id: 7,
            file_name: 'gba_bios.bin',
            file_size_bytes: biosData.length,
            sha1_hash: sha1(biosData),
            md5_hash: md5(biosData),
            missing_from_fs: false,
          },
        ])
      );
      return;
    }
    if (req.url === '/api/firmware/101/content/gba_bios.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(biosData);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    process.env.ROMM_URL = mock.url;
    process.env.ROMM_TOKEN = 'secret-bios-token';
    process.env.RETROARCH_PATH = retroarchPath;

    const progress = [];
    const result = await syncFirmware(7, {
      onProgress: (p) => progress.push(p),
      log: () => {},
    });

    assert.equal(result.skipped, false);
    assert.deepEqual(result.downloaded, ['gba_bios.bin']);
    assert.deepEqual(result.upToDate, []);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(progress, [{ current: 1, total: 1, fileName: 'gba_bios.bin' }]);
    assert.deepEqual(fs.readFileSync(path.join(systemDir, 'gba_bios.bin')), biosData);
    assert.equal(requests[1].auth, 'Bearer secret-bios-token');
  } finally {
    await mock.close();
  }
});

test('multi-file platform skips valid files, re-downloads mismatched, and downloads missing', async () => {
  const { dir, retroarchPath, systemDir } = createTempEnv();
  tempDirs.push(dir);
  fs.mkdirSync(systemDir, { recursive: true });

  const bios7 = Buffer.from('nds-bios7-valid');
  const bios9Good = Buffer.from('nds-bios9-expected');
  const bios9Bad = Buffer.from('nds-bios9-corrupt!'); // same length as expected
  const firmwareBin = Buffer.from('nds-firmware-bin');

  fs.writeFileSync(path.join(systemDir, 'bios7.bin'), bios7);
  fs.writeFileSync(path.join(systemDir, 'bios9.bin'), bios9Bad);

  const downloadUrls = [];
  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/firmware?platform_id=9') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 1,
            platform_id: 9,
            file_name: 'bios7.bin',
            file_size_bytes: bios7.length,
            sha1_hash: sha1(bios7),
            md5_hash: md5(bios7),
            missing_from_fs: false,
          },
          {
            id: 2,
            platform_id: 9,
            file_name: 'bios9.bin',
            file_size_bytes: bios9Good.length,
            sha1_hash: sha1(bios9Good),
            md5_hash: md5(bios9Good),
            missing_from_fs: false,
          },
          {
            id: 3,
            platform_id: 9,
            file_name: 'firmware.bin',
            file_size_bytes: firmwareBin.length,
            sha1_hash: '',
            md5_hash: md5(firmwareBin),
            missing_from_fs: false,
          },
          {
            id: 4,
            platform_id: 9,
            file_name: 'missing.bin',
            file_size_bytes: 10,
            sha1_hash: '',
            md5_hash: '',
            missing_from_fs: true,
          },
        ])
      );
      return;
    }
    downloadUrls.push(req.url);
    if (req.url === '/api/firmware/2/content/bios9.bin') {
      res.writeHead(200);
      res.end(bios9Good);
      return;
    }
    if (req.url === '/api/firmware/3/content/firmware.bin') {
      res.writeHead(200);
      res.end(firmwareBin);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    process.env.ROMM_URL = mock.url;
    process.env.ROMM_TOKEN = 'tok';
    process.env.RETROARCH_PATH = retroarchPath;

    const progress = [];
    const logs = [];
    const result = await syncFirmware(9, {
      onProgress: (p) => progress.push(p),
      log: (m) => logs.push(m),
    });

    assert.deepEqual(result.upToDate, ['bios7.bin']);
    assert.deepEqual(result.downloaded, ['bios9.bin', 'firmware.bin']);
    assert.deepEqual(result.missingFromServer, ['missing.bin']);
    assert.deepEqual(result.failed, []);
    assert.deepEqual(downloadUrls, [
      '/api/firmware/2/content/bios9.bin',
      '/api/firmware/3/content/firmware.bin',
    ]);
    assert.deepEqual(progress, [
      { current: 1, total: 2, fileName: 'bios9.bin' },
      { current: 2, total: 2, fileName: 'firmware.bin' },
    ]);
    assert.deepEqual(fs.readFileSync(path.join(systemDir, 'bios9.bin')), bios9Good);
    assert.deepEqual(fs.readFileSync(path.join(systemDir, 'firmware.bin')), firmwareBin);
    assert.ok(logs.some((l) => l.includes('missing.bin')));
  } finally {
    await mock.close();
  }
});

test('handles 403 missing firmware.read scope without throwing', async () => {
  const { dir, retroarchPath } = createTempEnv();
  tempDirs.push(dir);
  const mock = await startMockServer((_req, res) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: 'Insufficient scope' }));
  });

  try {
    process.env.ROMM_URL = mock.url;
    process.env.ROMM_TOKEN = 'limited-token';
    process.env.RETROARCH_PATH = retroarchPath;

    const logs = [];
    const result = await syncFirmware(5, { log: (m) => logs.push(m) });

    assert.equal(result.skipped, true);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /403/);
    assert.match(logs[0], /firmware\.read/);
  } finally {
    await mock.close();
  }
});

test('continues downloading remaining files when one fails and cleans up temp files', async () => {
  const { dir, retroarchPath, systemDir } = createTempEnv();
  tempDirs.push(dir);
  const okBytes = Buffer.from('scph5501-ok');

  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/firmware?platform_id=12') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 10,
            platform_id: 12,
            file_name: 'scph5500.bin',
            file_size_bytes: 100,
            sha1_hash: '',
            md5_hash: '',
            missing_from_fs: false,
          },
          {
            id: 11,
            platform_id: 12,
            file_name: 'scph5501.bin',
            file_size_bytes: okBytes.length,
            sha1_hash: sha1(okBytes),
            md5_hash: '',
            missing_from_fs: false,
          },
        ])
      );
      return;
    }
    if (req.url === '/api/firmware/10/content/scph5500.bin') {
      res.writeHead(500);
      res.end('boom');
      return;
    }
    if (req.url === '/api/firmware/11/content/scph5501.bin') {
      res.writeHead(200);
      res.end(okBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    process.env.ROMM_URL = mock.url;
    process.env.ROMM_TOKEN = 'tok';
    process.env.RETROARCH_PATH = retroarchPath;

    const logs = [];
    const result = await syncFirmware(12, { log: (m) => logs.push(m) });

    assert.deepEqual(result.failed, ['scph5500.bin']);
    assert.deepEqual(result.downloaded, ['scph5501.bin']);
    assert.deepEqual(fs.readFileSync(path.join(systemDir, 'scph5501.bin')), okBytes);
    const files = fs.readdirSync(systemDir);
    assert.deepEqual(files, ['scph5501.bin']);
    assert.ok(logs.some((l) => l.includes('scph5500.bin') && l.includes('500')));
  } finally {
    await mock.close();
  }
});

test('isFirmwareFileValid checks size when no hashes are provided', () => {
  const { dir } = createTempEnv();
  tempDirs.push(dir);
  const filePath = path.join(dir, 'bios.bin');
  fs.writeFileSync(filePath, Buffer.alloc(16, 0xaa));

  assert.equal(isFirmwareFileValid(filePath, { file_size_bytes: 16 }), true);
  assert.equal(isFirmwareFileValid(filePath, { file_size_bytes: 32 }), false);
  assert.equal(isFirmwareFileValid(path.join(dir, 'nope.bin'), { file_size_bytes: 16 }), false);
});
