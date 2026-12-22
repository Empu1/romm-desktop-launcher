const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nextRelease } = require('../scripts/next-release');

test('the patch follows the highest numeric stable tag, ignoring malformed and prerelease tags', () => {
  const tags = ['v1.9.99', 'v2.10.10', 'v2.10.9', 'v2.9.20', 'v3.0.0-rc.1', 'v3.00.0', 'latest'];
  assert.equal(nextRelease(tags, ['v3.0.0-rc.1'], '1.0.0'), 'v2.10.11');
  assert.equal(nextRelease(['v1.0.1', 'v1.0.2'], [], '1.0.0'), 'v1.0.3');
});

test('the package version is the floor when bootstrapping releases', () => {
  assert.equal(nextRelease([], [], '1.0.0'), 'v1.0.1');
  assert.equal(nextRelease(['v0.9.9'], [], '1.0.0'), 'v1.0.1');
  assert.throws(() => nextRelease(['v1.0.999999999'], [], '1.0.0'), /limit/);
});

test('a merge already included in a stable tag must not be republished', () => {
  assert.equal(nextRelease(['v1.0.2'], ['v1.0.2'], '1.0.0'), null);
});
