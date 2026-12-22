const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterRoms, getFilterPills, isRestoredSearch } = require('../public/library');

const roms = [
  { id: 1, platform_slug: 'nes', name: 'Misión Lunar', fs_name: 'Moon Quest (EU).nes' },
  { id: 2, platform_slug: 'gb', name: 'Mision Solar' },
  { id: 3, platform_slug: 'nes', name: null, fs_name: 'Cañón.nes' },
];
const collections = [
  { id: 'col_7', name: 'Favorites', rom_ids: [3, 2, 99] },
  { id: 'smart_7', name: 'Recent', rom_ids: [] },
];

test('empty search preserves library order and includes untitled games', () => {
  assert.deepEqual(filterRoms(roms, { search: '' }), roms);
  assert.deepEqual(filterRoms([]), []);
});

test('search ignores case and accents in titles, filenames and the query', () => {
  assert.deepEqual(filterRoms(roms, { search: 'mISIoN' }), [roms[0], roms[1]]);
  assert.deepEqual(filterRoms(roms, { search: 'MISIÓn s' }), [roms[1]]);
  assert.deepEqual(filterRoms(roms, { search: 'canon' }), [roms[2]]);
  assert.deepEqual(filterRoms(roms, { search: '(eu)' }), [roms[0]]);
  assert.deepEqual(filterRoms(roms, { search: 'missing' }), []);
});

test('platform selection combines with search and ignores an inactive collection', () => {
  const options = { selectedPlatform: 'nes', collections, selectedCollectionId: 'col_7' };
  assert.deepEqual(filterRoms(roms, options), [roms[0], roms[2]]);
  assert.deepEqual(filterRoms(roms, { ...options, search: 'mision' }), [roms[0]]);
});

test('collection selection ignores the previous platform and preserves library order', () => {
  const options = {
    filterMode: 'collections',
    collections,
    selectedCollectionId: 'col_7',
    selectedPlatform: 'nes',
  };
  assert.deepEqual(filterRoms(roms, options), [roms[1], roms[2]]);
  assert.deepEqual(filterRoms(roms, { ...options, search: 'Misión' }), [roms[1]]);
});

test('empty or removed collections do not expose the entire library', () => {
  for (const selectedCollectionId of ['smart_7', 'col_99']) {
    const options = { filterMode: 'collections', collections, selectedCollectionId };
    assert.deepEqual(filterRoms(roms, options), []);
  }
});

test('platform pills omit empty platforms and include a localized total', () => {
  const platforms = [
    { slug: 'gb', name: 'Game Boy' },
    { slug: 'gba', name: 'Game Boy Advance' },
    { slug: 'nes', name: 'NES' },
  ];
  const options = { filterMode: 'platforms', platforms, allLabel: 'Todos' };
  assert.deepEqual(getFilterPills(roms, options), [
    { id: 'all', name: 'Todos (3)' },
    { id: 'gb', name: 'Game Boy (1)' },
    { id: 'nes', name: 'NES (2)' },
  ]);
});

test('collection pills count only ROMs present in the library', () => {
  assert.deepEqual(getFilterPills(roms, { filterMode: 'collections', collections }), [
    { id: 'col_7', name: 'Favorites (2)' },
    { id: 'smart_7', name: 'Recent (0)' },
  ]);
});

test('autofill and restored settings URLs are distinguished from real queries', () => {
  const url = 'https://romm.example';
  assert.equal(isRestoredSearch(' https://romm.example/ ', url, false), true);
  assert.equal(isRestoredSearch('autofilled text', url, true), true);
  assert.equal(isRestoredSearch('romm', url, false), false);
  assert.equal(isRestoredSearch('Misión', '', false), false);
});
