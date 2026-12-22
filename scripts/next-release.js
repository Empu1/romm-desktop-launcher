const { execFileSync } = require('node:child_process');
const { version } = require('../package.json');

// Match the stable tags the bootstrap can install. Ignore prereleases and
// unrelated tags, even if they sort after the latest stable release.
const stableTag = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function nextRelease(tags, containingHead, baseVersion = version) {
  // A rerun of an already shipped merge, or an older run queued out of order.
  if (containingHead.some(tag => stableTag.test(tag))) return null;

  const versions = [`v${baseVersion}`, ...tags]
    .map(tag => stableTag.exec(tag))
    .filter(Boolean)
    .map(match => match.slice(1).map(Number));
  const [major, minor, patch] = versions.sort(
    (a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]
  )[0];
  if (patch === 999999999) throw new Error('Patch exceeds the updater version limit.');
  return `v${major}.${minor}.${patch + 1}`;
}

if (require.main === module) {
  const tags = (...args) => execFileSync('git', ['tag', '--list', ...args], { encoding: 'utf8' }).split(/\r?\n/);
  const tag = nextRelease(tags(), tags('--contains', 'HEAD'));
  if (tag) console.log(tag);
}

module.exports = { nextRelease };
