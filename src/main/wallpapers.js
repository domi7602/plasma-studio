const fs = require('fs');
const path = require('path');
const os = require('os');
const { fileUriFromPath } = require('../shared/paths');
const { cacheKeyFor } = require('./wallpaperThumbs');

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.config', 'plasma-studio');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const THUMB_SIZE = 480;
const THUMB_QUALITY = 0.82;

function loadAppConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return { customWallpaperDirs: [] };
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    throw new Error(`Ungültige Wallpaper-Konfiguration: ${CONFIG_FILE}`);
  }
}

function saveAppConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

function customDirs(cfg) {
  const dirs = Array.isArray(cfg?.customWallpaperDirs) ? cfg.customWallpaperDirs : [];
  return dirs.filter((dir) => typeof dir === 'string' && path.isAbsolute(dir));
}

function addWallpaperDirectory(dirPath) {
  const resolved = path.resolve(dirPath);
  let isDir = false;
  try {
    isDir = fs.statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }
  if (!path.isAbsolute(resolved) || !isDir) throw new Error('Ordner existiert nicht.');

  const cfg = loadAppConfig();
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error('Ungültige Wallpaper-Konfiguration.');
  }
  const dirs = customDirs(cfg);
  if (!dirs.includes(resolved)) dirs.push(resolved);
  cfg.customWallpaperDirs = dirs;
  saveAppConfig(cfg);
  return dirs;
}

function removeWallpaperDirectory(dirPath) {
  const cfg = loadAppConfig();
  cfg.customWallpaperDirs = customDirs(cfg).filter((dir) => dir !== dirPath);
  saveAppConfig(cfg);
  return cfg.customWallpaperDirs;
}

function scanDirRecursive(dir, groupLabel, depth, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const filename = entry.name;
    if (filename.startsWith('.')) continue;
    const fullPath = path.join(dir, filename);
    if (entry.isDirectory() && depth < 4) {
      scanDirRecursive(fullPath, depth === 0 ? filename : groupLabel, depth + 1, out);
    } else if (entry.isFile()) {
      const item = wallpaper(fullPath, filename, groupLabel);
      if (item) out.push(item);
    }
  }
}

function wallpaper(filePath, filename, group) {
  const ext = path.extname(filePath).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return null;

  let info;
  try {
    info = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (info.size < 4096) return null;

  const key = cacheKeyFor(filePath, info.mtimeMs, info.size, THUMB_SIZE, THUMB_QUALITY);
  const name = path.basename(filePath, ext).replace(/[_-]+/g, ' ');
  const previewUrl = `studio-img://local/?path=${encodeURIComponent(filePath)}&thumb=${key}`;

  return {
    name,
    filename,
    path: filePath,
    uri: fileUriFromPath(filePath),
    group,
    size: info.size,
    previewUrl,
  };
}

function listWallpapers() {
  const cfg = loadAppConfig();
  const external = customDirs(cfg);
  const items = [];

  scanDirRecursive('/usr/share/wallpapers', 'KDE', 0, items);
  scanDirRecursive('/usr/share/backgrounds', 'System', 0, items);
  scanDirRecursive(path.join(HOME, 'Pictures'), 'Bilder', 0, items);
  for (const dir of external) {
    scanDirRecursive(dir, path.basename(dir) || dir, 0, items);
  }

  const seen = new Set();
  const unique = items.filter((item) => {
    if (seen.has(item.path)) return false;
    seen.add(item.path);
    return true;
  });

  return { items: unique, customDirs: external };
}

module.exports = {
  listWallpapers,
  addWallpaperDirectory,
  removeWallpaperDirectory,
  CONFIG_DIR,
  CONFIG_FILE,
};
