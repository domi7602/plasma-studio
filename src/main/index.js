const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { fileUriFromPath } = require('../shared/paths');

const cinnamon = require('./cinnamon');
const themeStudio = require('./themeStudio');
const wallpapers = require('./wallpapers');
const wallpaperThumbs = require('./wallpaperThumbs');
const presets = require('./presets');

let mainWindow = null;

// Register privileged custom protocol for safe local image loading (wallpapers)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'studio-img',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: false,
    },
  },
]);

const ALLOWED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.svg']);

function setupProtocols() {
  protocol.handle('studio-img', (request) => {
    try {
      const url = new URL(request.url);
      const rawPath = url.searchParams.get('path');
      if (!rawPath) return new Response('Missing path', { status: 400 });
      const resolved = path.resolve(rawPath);
      const ext = path.extname(resolved).toLowerCase();
      if (!ALLOWED_IMAGE_EXTS.has(ext)) {
        return new Response('Unsupported file type', { status: 403 });
      }
      if (!fs.existsSync(resolved)) {
        return new Response('Not found', { status: 404 });
      }

      // The renderer may ask for an already generated thumbnail
      // (studio-img://local/?path=...&thumb=<cache key>).
      const thumb = url.searchParams.get('thumb');
      if (thumb && /^[a-f0-9]{24}$/.test(thumb)) {
        const cached = path.join(wallpaperThumbs.CACHE_DIR, `${thumb}.jpg`);
        if (fs.existsSync(cached)) {
          return net.fetch(pathToFileURL(cached).toString());
        }
      }

      // preview=desktop requests the large desktop preview used by the
      // interactive stage. The original image is served and scaled by the UI.
      return net.fetch(pathToFileURL(resolved).toString());
    } catch {
      return new Response('Error', { status: 500 });
    }
  });
}

let wallpaperThumbsJob = null;
let wallpaperThumbsRequestAll = false;
const STARTUP_THUMB_LIMIT = 120;

function listWallpapersWithThumbs() {
  const data = wallpapers.listWallpapers();
  wallpaperThumbs.attachThumbPaths(data.items);
  return data;
}

function startWallpaperThumbs(requestAll = false) {
  if (requestAll) wallpaperThumbsRequestAll = true;
  if (wallpaperThumbsJob) return wallpaperThumbsJob;

  const { items } = wallpapers.listWallpapers();
  const missing = items.filter((item) => !wallpaperThumbs.hasThumb(item));
  if (!missing.length) {
    wallpaperThumbsRequestAll = false;
    return Promise.resolve({ generated: 0, total: items.length });
  }

  const batch = wallpaperThumbsRequestAll ? missing : missing.slice(0, STARTUP_THUMB_LIMIT);
  let generatedCount = 0;
  wallpaperThumbsJob = wallpaperThumbs
    .generateMissingThumbnails(batch)
    .then(({ generated }) => {
      generatedCount = generated;
      if (!generated) return;
      const data = listWallpapersWithThumbs();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('wallpapers:thumbs-ready', data);
      }
    })
    .catch((err) => {
      console.warn('Wallpaper-Thumbnails konnten nicht erzeugt werden:', err);
    })
    .finally(() => {
      wallpaperThumbsJob = null;
      if (generatedCount > 0 && wallpaperThumbsRequestAll && batch.length < missing.length) {
        startWallpaperThumbs(true);
      }
    });

  return wallpaperThumbsJob;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1020,
    minHeight: 680,
    frame: false,
    backgroundColor: '#0e1017',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.once('did-finish-load', () => {
    // Build missing thumbnails in the background so the gallery never decodes
    // multi-megapixel originals while the user switches sections.
    setTimeout(() => startWallpaperThumbs(false), 1500);
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:maximized', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:maximized', false);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    wallpaperThumbs.destroy();
  });
}

function registerIpcHandlers() {
  // Window controls
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());

  ipcMain.handle('clipboard:copy', (_ev, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  // Core Plasma state & catalogs
  ipcMain.handle('cinnamon:bootstrap', async () => {
    const state = await cinnamon.getFullState();
    await presets.ensureInitialBackup(state);
    const [fonts, sysInfo] = await Promise.all([
      cinnamon.listSystemFonts(),
      cinnamon.getSystemInfo(),
    ]);
    const themes = cinnamon.scanThemes();
    const { icons, cursors } = cinnamon.scanIconsAndCursors();
    const studioThemes = themeStudio.listStudioThemes();
    const presetList = presets.listPresets();

    return {
      state,
      catalogs: {
        globalThemes: themes.globalThemes,
        plasmaStyles: themes.plasmaStyles,
        colorSchemes: themes.colorSchemes,
        windowDecorations: themes.windowDecorations,
        gtkThemes: themes.gtkThemes,
        icons,
        cursors,
        fonts,
      },
      studio: {
        defaultConfig: themeStudio.DEFAULT_STUDIO_CONFIG,
        templates: themeStudio.STUDIO_TEMPLATES,
        savedThemes: studioThemes,
      },
      presets: presetList,
      sysInfo,
    };
  });

  ipcMain.handle('cinnamon:getState', async () => cinnamon.getFullState());

  ipcMain.handle('cinnamon:setSetting', async (_ev, key, value) => {
    await cinnamon.applySetting(key, value);
    return cinnamon.getFullState();
  });

  ipcMain.handle('cinnamon:reloadTheme', async (_ev, themeName) => {
    await cinnamon.reloadTheme(themeName);
    return true;
  });

  ipcMain.handle('cinnamon:rescanThemes', async () => {
    const themes = cinnamon.scanThemes();
    const { icons, cursors } = cinnamon.scanIconsAndCursors();
    return {
      ...themes,
      icons,
      cursors,
      fonts: await cinnamon.listSystemFonts(),
      savedStudioThemes: themeStudio.listStudioThemes(),
    };
  });

  // Live Theme Studio
  ipcMain.handle('studio:previewCss', async (_ev, config) => {
    const { css } = themeStudio.generateThemeCss(config);
    return css;
  });

  ipcMain.handle('studio:applyTheme', async (_ev, config, applyNow = true) => {
    const result = await themeStudio.saveAndApplyStudioTheme(config, applyNow);
    const state = await cinnamon.getFullState();
    const themes = cinnamon.scanThemes();
    return {
      result,
      state,
      colorSchemes: themes.colorSchemes,
      savedStudioThemes: themeStudio.listStudioThemes(),
    };
  });

  ipcMain.handle('studio:deleteTheme', async (_ev, themeName) => {
    themeStudio.deleteStudioTheme(themeName);
    const themes = cinnamon.scanThemes();
    return {
      colorSchemes: themes.colorSchemes,
      savedStudioThemes: themeStudio.listStudioThemes(),
    };
  });

  ipcMain.handle('studio:openThemesFolder', async () => {
    const info = await cinnamon.getSystemInfo();
    fs.mkdirSync(info.themesDir, { recursive: true });
    await shell.openPath(info.themesDir);
    return true;
  });

  // Wallpapers
  ipcMain.handle('wallpapers:list', async () => {
    const data = listWallpapersWithThumbs();
    startWallpaperThumbs(true);
    return data;
  });

  ipcMain.handle('wallpapers:pickFolder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Wallpaper-Ordner hinzufügen',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    wallpapers.addWallpaperDirectory(res.filePaths[0]);
    const data = listWallpapersWithThumbs();
    startWallpaperThumbs(true);
    return data;
  });

  ipcMain.handle('wallpapers:removeFolder', async (_ev, dirPath) => {
    wallpapers.removeWallpaperDirectory(dirPath);
    return listWallpapersWithThumbs();
  });

  ipcMain.handle('wallpapers:pickImage', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Eigenes Wallpaper wählen',
      filters: [{ name: 'Bilder', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const uri = fileUriFromPath(res.filePaths[0]);
    await cinnamon.applySetting('background.pictureUri', uri);
    return cinnamon.getFullState();
  });

  // Presets & Snapshots
  ipcMain.handle('presets:list', async () => presets.listPresets());

  ipcMain.handle('presets:create', async (_ev, name, description) => {
    const created = await presets.createSnapshot(name, description);
    return { created, list: presets.listPresets() };
  });

  ipcMain.handle('presets:apply', async (_ev, id) => {
    const { state, warnings } = await presets.applyPresetById(id);
    const themes = cinnamon.scanThemes();
    return {
      state,
      warnings,
      colorSchemes: themes.colorSchemes,
      savedStudioThemes: themeStudio.listStudioThemes(),
    };
  });

  ipcMain.handle('presets:delete', async (_ev, id) => {
    presets.deletePreset(id);
    return presets.listPresets();
  });

  ipcMain.handle('presets:import', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Preset importieren',
      filters: [{ name: 'Plasma Studio Preset', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    const imported = presets.importPresetFromFile(res.filePaths[0]);
    return { imported, list: presets.listPresets() };
  });

  ipcMain.handle('presets:export', async (_ev, id, suggestedName) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Preset exportieren',
      defaultPath: `${suggestedName || id}.json`,
      filters: [{ name: 'Plasma Studio Preset', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return false;
    presets.exportPresetToFile(id, res.filePath);
    return true;
  });
}

app.whenReady().then(() => {
  setupProtocols();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  wallpaperThumbs.destroy();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
