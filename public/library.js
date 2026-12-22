function normalizeSearch(value) {
  return (value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Edge can restore the settings URL in the search box without firing input.
function isRestoredSearch(value, serverUrl, autofilled) {
  return autofilled || Boolean(serverUrl && value.trim().replace(/\/+$/, '') === serverUrl);
}

function filterRoms(roms, {
  search = '',
  filterMode = 'platforms',
  selectedPlatform = 'all',
  collections = [],
  selectedCollectionId = '',
} = {}) {
  const query = normalizeSearch(search);
  let collectionIds = null;
  if (filterMode === 'collections' && selectedCollectionId) {
    const collection = collections.find((c) => c.id === selectedCollectionId);
    collectionIds = new Set(collection?.rom_ids || []);
  }

  return roms.filter((rom) => {
    if (filterMode === 'collections') {
      if (collectionIds && !collectionIds.has(rom.id)) return false;
    } else if (selectedPlatform !== 'all' && rom.platform_slug !== selectedPlatform) {
      return false;
    }
    return (
      !query ||
      normalizeSearch(rom.name).includes(query) ||
      normalizeSearch(rom.fs_name).includes(query)
    );
  });
}

function getFilterPills(roms, { filterMode, collections, platforms, allLabel }) {
  if (filterMode === 'collections') {
    const romIds = new Set(roms.map((rom) => rom.id));
    return collections.map((collection) => {
      const count = (collection.rom_ids || []).filter((id) => romIds.has(id)).length;
      return { id: collection.id, name: `${collection.name} (${count})` };
    });
  }

  const counts = Object.create(null);
  for (const rom of roms) {
    counts[rom.platform_slug] = (counts[rom.platform_slug] || 0) + 1;
  }
  return [
    { id: 'all', name: `${allLabel} (${roms.length})` },
    ...platforms
      .filter((p) => counts[p.slug])
      .map((p) => ({ id: p.slug, name: `${p.name} (${counts[p.slug]})` })),
  ];
}

if (typeof module !== 'undefined') {
  module.exports = { filterRoms, getFilterPills, isRestoredSearch };
}
