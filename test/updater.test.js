const { after, before, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');

const name = 'RomM-Desktop-Launcher-win-x64.zip';
const digest = 'a'.repeat(64);
function release(version = '1.10.0', asset = {}) {
  const url = `https://github.com/Empu1/romm-desktop-launcher/releases/download/v${version}/${name}`;
  return {
    tag_name: `v${version}`, draft: false, prerelease: false,
    assets: [{ name, state: 'uploaded', size: 128, digest: `sha256:${digest}`, browser_download_url: url, ...asset }],
  };
}

// Exercise both the .bat runtime and the PowerShell used by the release workflow.
for (const shell of process.platform === 'win32' ? ['powershell.exe', 'pwsh'] : ['pwsh']) {
  describe(`Updater (${shell})`, () => {
    const cases = [];
    let results;
    let root;
    const temp = realpathSync(tmpdir());

    // Batch fixtures to pay the PowerShell startup cost only once per suite.
    before(() => {
      root = mkdtempSync(join(temp, 'romm-test-'));
      for (const scenario of cases) {
        if (scenario.stage) scenario.stage = mkdtempSync(join(root, 'stage-'));
      }
      const output = execFileSync(shell, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(__dirname, 'updater-fixtures.ps1'),
      ], {
        // Let each shell load its own built-in modules even when started from the other one.
        env: { ...process.env, PSModulePath: undefined },
        input: JSON.stringify(cases), encoding: 'utf8', timeout: 30000, windowsHide: true,
      });
      results = JSON.parse(output);
      assert.equal(results.length, cases.length);
    });
    after(() => {
      if (!root) return;
      assert.equal(dirname(realpathSync(root)), temp);
      rmSync(root, { recursive: true });
    });

    function scenario(title, options, check) {
      const fixture = { current: '1.9.9', release: release(), ...options };
      const index = cases.push(fixture) - 1;
      test(title, () => check(results[index], fixture));
    }

    for (const [current, version] of [['1.9.9', '1.9.10'], ['1.9.9', '1.10.0'], ['1.99.99', '2.0.0']]) {
      const candidate = release(version);
      scenario(`offers ${version} over ${current}`, { current, release: candidate }, result => {
        assert.deepEqual(result, { version, size: 128, digest, url: candidate.assets[0].browser_download_url });
      });
    }

    for (const [reason, options] of [
      ['same version', { current: '1.10.0' }],
      ['downgrade', { current: '1.11.0' }],
      ['draft', { release: { ...release(), draft: true } }],
      ['prerelease', { release: { ...release(), prerelease: true } }],
      ['non-stable tag', { release: release('1.10.0-rc.1') }],
      ['unrelated asset', { release: release('1.10.0', { name: 'other.zip' }) }],
      ['unfinished upload', { release: release('1.10.0', { state: 'open' }) }],
    ]) {
      scenario(`ignores ${reason}`, options, result => assert.deepEqual(result, { skipped: true }));
    }

    for (const [reason, candidate, error] of [
      ['leading zero', release('1.010.0'), /stable version/],
      ['duplicate assets', { ...release(), assets: [...release().assets, ...release().assets] }, /ambiguous/],
      ['missing digest', release('1.10.0', { digest: null }), /SHA-256/],
      ['oversized ZIP', release('1.10.0', { size: 160 * 1024 * 1024 + 1 }), /size/],
      ['foreign host', release('1.10.0', { browser_download_url: 'https://example.org/app.zip' }), /Untrusted/],
      ['wrong tag in URL', release('1.10.0', { browser_download_url: release('1.9.9').assets[0].browser_download_url }), /expected release/],
    ]) {
      scenario(`rejects ${reason}`, { release: candidate }, result => assert.match(result.error, error));
    }

    scenario('stages the verified app without replacing the bootstrap', { stage: true }, (result, { stage }) => {
      assert.equal(result.Version, '1.10.0', result.error);
      assert.deepEqual(readdirSync(stage), [result.Name]);
      const app = join(stage, result.Name);
      assert.equal(JSON.parse(readFileSync(join(app, 'package.json'))).version, '1.10.0');
      assert.deepEqual(readdirSync(app).sort(), [
        'index.js', 'lib', 'node_modules', 'package-lock.json', 'package.json', 'public', 'runtime', 'server.js',
      ]);
    });
    scenario('rejects a digest mismatch and cleans up', { stage: true, corrupt: true }, (result, { stage }) => {
      assert.match(result.error, /digest does not match/);
      assert.deepEqual(readdirSync(stage), []);
    });
    scenario('removes a staged app with the wrong version', { stage: true, release: release('1.10.1') }, (result, { stage }) => {
      assert.match(result.error, /version does not match/);
      assert.deepEqual(readdirSync(stage), []);
    });
  });
}
