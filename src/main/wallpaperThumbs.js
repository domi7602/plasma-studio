const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileUriFromPath } = require('../shared/paths');

const CACHE_DIR = path.join(os.homedir(), '.cache', 'plasma-studio', 'wallpaper-thumbs');
const THUMB_WIDTH = 480;
const THUMB_QUALITY = 0.82;
const CONCURRENCY = 2;

let activeWindow = null;
let activeJob = null;

function cacheKeyFor(filePath, mtimeMs, size, width = THUMB_WIDTH, quality = THUMB_QUALITY) {
  return crypto
    .createHash('sha1')
    .update(`${filePath}|${mtimeMs || 0}|${size || 0}|${width}|${quality}`)
    .digest('hex')
    .slice(0, 24);
}

function cacheKey(item) {
  // The wallpaper entry already carries the key inside its preview URI.
  if (item?.previewUrl) {
    try {
      const thumb = new URL(item.previewUrl).searchParams.get('thumb');
      if (thumb) return thumb;
    } catch {
      // ungültige URI, unten neu berechnen
    }
  }
  return cacheKeyFor(item.path, item.mtimeMs, item.size);
}

function thumbPathFor(item) {
  return path.join(CACHE_DIR, `${cacheKey(item)}.jpg`);
}

function hasThumb(item) {
  return fs.existsSync(thumbPathFor(item));
}

function attachThumbPaths(items) {
  for (const item of items) {
    if (hasThumb(item)) item.thumbPath = thumbPathFor(item);
  }
  return items;
}

function destroy() {
  if (activeWindow && !activeWindow.isDestroyed()) {
    activeWindow.destroy();
  }
  activeWindow = null;
}

async function renderThumbs(items) {
  const { BrowserWindow } = require('electron');
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    width: 420,
    height: 320,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  activeWindow = win;

  try {
    await win.loadFile(path.join(__dirname, '..', 'renderer', 'thumbgen.html'));
    const payload = items.map((item) => ({
      path: item.path,
      url: fileUriFromPath(item.path),
    }));
    const script = `window.generateThumbnails(${JSON.stringify(payload)}, ${THUMB_WIDTH}, ${THUMB_QUALITY}, ${CONCURRENCY})`;
    const results = await win.webContents.executeJavaScript(script, true);
    const byPath = new Map(items.map((item) => [item.path, item]));
    let generated = 0;

    for (const result of results || []) {
      if (!result?.dataUrl || !result.path) continue;
      const item = byPath.get(result.path);
      if (!item) continue;
      const comma = result.dataUrl.indexOf(',');
      if (comma < 0) continue;
      const target = thumbPathFor(item);
      const tmp = `${target}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, Buffer.from(result.dataUrl.slice(comma + 1), 'base64'), {
          mode: 0o600,
        });
        fs.renameSync(tmp, target);
        generated += 1;
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore
        }
      }
    }

    return { generated, total: items.length };
  } finally {
    destroy();
  }
}

function generateMissingThumbnails(items) {
  if (activeJob) return activeJob;

  const missing = items.filter((item) => !fs.existsSync(thumbPathFor(item)));
  if (!missing.length) {
    return Promise.resolve({ generated: 0, total: items.length });
  }

  activeJob = (async () => {
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
    return renderThumbs(missing);
  })().finally(() => {
    activeJob = null;
  });

  return activeJob;
}

module.exports = {
  CACHE_DIR,
  THUMB_WIDTH,
  THUMB_QUALITY,
  cacheKey,
  cacheKeyFor,
  attachThumbPaths,
  generateMissingThumbnails,
  hasThumb,
  thumbPathFor,
  destroy,
};
