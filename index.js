const { getPlatforms, searchRoms, getRom } = require('./lib/romm');
const { downloadRom } = require('./lib/download');
const { getCore } = require('./lib/cores');
const { launchRetroArch } = require('./lib/launch');
const {
  pullSave,
  pushSave,
  findExistingLocalSave,
  getFileHash,
} = require('./lib/saves');

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === '--list-platforms') {
    const platforms = await getPlatforms();
    platforms.forEach((p) => console.log(`${p.id}\t${p.slug}\t${p.name}`));
    return;
  }

  if (args[0] === '--search') {
    const query = args.slice(1).join(' ');
    if (!query) {
      console.log('Usage: node index.js --search "Super Mario"');
      process.exit(1);
    }
    const results = await searchRoms(query);
    results.forEach((r) =>
      console.log(`${r.id}\t[${r.platform_slug}]\t${r.name}`)
    );
    return;
  }

  const romId = args[0];
  if (!romId) {
    console.log('Usage:');
    console.log('  node index.js --list-platforms');
    console.log('  node index.js --search "game name"');
    console.log('  node index.js <romId>');
    process.exit(1);
  }

  const rom = await getRom(romId);
  console.log('Game:', rom.name);

  const core = getCore(rom);
  if (!core) {
    console.error('No core mapped for platform:', rom.platform_slug);
    process.exit(1);
  }

  const localPath = await downloadRom(rom);
  await pullSave(rom.id, localPath, core);

  const existingSave = findExistingLocalSave(localPath, core);
  const beforeHash = getFileHash(existingSave);

  await launchRetroArch(localPath, core);
  await pushSave(rom.id, localPath, beforeHash, core);
}

main().catch((err) => {
  console.error('Error:', err.response?.data || err.message);
  process.exit(1);
});