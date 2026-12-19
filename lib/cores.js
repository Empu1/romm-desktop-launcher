// Map RomM platform slug -> Accuracy-focused RetroArch core filename
const CORE_MAP = {
  // Nintendo
  nes: 'mesen_libretro.dll',
  famicom: 'mesen_libretro.dll',
  fds: 'mesen_libretro.dll',
  snes: 'bsnes_libretro.dll',
  sfam: 'bsnes_libretro.dll',
  sufami: 'snes9x_libretro.dll',
  'sufami-turbo': 'snes9x_libretro.dll',
  gb: 'sameboy_libretro.dll',
  gbc: 'sameboy_libretro.dll',
  gba: 'mgba_libretro.dll',
  virtualboy: 'mednafen_vb_libretro.dll',
  nds: 'melondsds_libretro.dll',
  '3ds': 'azahar_libretro.dll',
  'new-nintendo-3ds': 'azahar_libretro.dll',
  n64: 'mupen64plus_next_libretro.dll',
  ngc: 'dolphin_libretro.dll',
  wii: 'dolphin_libretro.dll',

  // Sony
  psx: 'swanstation_libretro.dll',
  ps2: 'pcsx2_libretro.dll',
  psp: 'ppsspp_libretro.dll',

  // Sega
  sms: 'genesis_plus_gx_libretro.dll',
  gamegear: 'genesis_plus_gx_libretro.dll',
  genesis: 'genesis_plus_gx_libretro.dll',
  megadrive: 'genesis_plus_gx_libretro.dll',
  segacd: 'genesis_plus_gx_libretro.dll',
  '32x': 'picodrive_libretro.dll',
  sega32x: 'picodrive_libretro.dll',
  saturn: 'mednafen_saturn_libretro.dll',
  dc: 'flycast_libretro.dll',
  dreamcast: 'flycast_libretro.dll',

  // NEC & SNK
  tg16: 'mednafen_pce_libretro.dll',
  'turbografx-16': 'mednafen_pce_libretro.dll',
  'pc-engine': 'mednafen_pce_libretro.dll',
  pce: 'mednafen_pce_libretro.dll',
  supergrafx: 'mednafen_pce_libretro.dll',
  'turbografx-cd': 'mednafen_pce_libretro.dll',
  'pc-engine-cd': 'mednafen_pce_libretro.dll',
  'pce-cd': 'mednafen_pce_libretro.dll',
  'neo-geo-pocket': 'mednafen_ngp_libretro.dll',
  ngp: 'mednafen_ngp_libretro.dll',
  'neo-geo-pocket-color': 'mednafen_ngp_libretro.dll',
  ngpc: 'mednafen_ngp_libretro.dll',
  neogeoaes: 'fbneo_libretro.dll',
  'neo-geo-aes': 'fbneo_libretro.dll',
  neogeomvs: 'fbneo_libretro.dll',
  'neo-geo-mvs': 'fbneo_libretro.dll',
  neogeo: 'fbneo_libretro.dll',
  'neo-geo-cd': 'fbneo_libretro.dll',
  neogeocd: 'neocd_libretro.dll',

  // Bandai, Philips & 3DO
  wonderswan: 'mednafen_wswan_libretro.dll',
  'wonderswan-color': 'mednafen_wswan_libretro.dll',
  wswan: 'mednafen_wswan_libretro.dll',
  wswanc: 'mednafen_wswan_libretro.dll',
  'philips-cd-i': 'same_cdi_libretro.dll',
  cdi: 'same_cdi_libretro.dll',
  '3do': 'opera_libretro.dll',

  // Atari
  atari2600: 'stella_libretro.dll',
  'atari-2600': 'stella_libretro.dll',
  atari5200: 'a5200_libretro.dll',
  atari7800: 'prosystem_libretro.dll',
  'atari-7800': 'prosystem_libretro.dll',
  lynx: 'mednafen_lynx_libretro.dll',
  'atari-lynx': 'handy_libretro.dll',
  jaguar: 'virtualjaguar_libretro.dll',

  // Arcade & Home Computers
  arcade: 'fbneo_libretro.dll',
  dos: 'dosbox_pure_libretro.dll',
  'ms-dos': 'dosbox_pure_libretro.dll',
  scummvm: 'scummvm_libretro.dll',
  c64: 'vice_x64sc_libretro.dll',
  amiga: 'puae_libretro.dll',
};

function getCore(rom) {
  const key = (
    rom.platform_slug ||
    rom.platform?.slug ||
    rom.platform?.name ||
    ''
  ).toLowerCase();
  return CORE_MAP[key] || null;
}

module.exports = { getCore, CORE_MAP };