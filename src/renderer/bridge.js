(() => {
  // The legacy Electron launcher already supplies this interface via preload.
  if (window.plasmaStudio) return;

  const native = window.webkit?.messageHandlers?.plasmaStudio;
  if (!native) return;

  const invoke = (method, args) =>
    native.postMessage(JSON.stringify({ method, args })).then(JSON.parse);

  window.plasmaStudio = {
    minimize: () => invoke('minimize'),
    toggleMaximize: () => invoke('toggleMaximize'),
    close: () => invoke('close'),
    copyText: (text) => invoke('copyText', { text }),

    bootstrap: () => invoke('bootstrap'),
    getState: () => invoke('getState'),
    setSetting: (key, value) => invoke('setSetting', { key, value }),
    reloadTheme: (themeName) => invoke('reloadTheme', { themeName }),
    rescanThemes: () => invoke('rescanThemes'),

    previewStudioCss: (config) => invoke('previewStudioCss', { config }),
    applyStudioTheme: (config, applyNow = true) => invoke('applyStudioTheme', { config, applyNow }),
    deleteStudioTheme: (themeName) => invoke('deleteStudioTheme', { themeName }),
    openThemesFolder: () => invoke('openThemesFolder'),

    listWallpapers: () => invoke('listWallpapers'),
    desktopPreviewUrl: (path) => `studio-img://local/?path=${encodeURIComponent(path)}&preview=desktop`,
    pickWallpaperFolder: () => invoke('pickWallpaperFolder'),
    removeWallpaperFolder: (dirPath) => invoke('removeWallpaperFolder', { dirPath }),
    pickWallpaperImage: () => invoke('pickWallpaperImage'),

    listPresets: () => invoke('listPresets'),
    createSnapshot: (name, description) => invoke('createSnapshot', { name, description }),
    applyPreset: (id) => invoke('applyPreset', { id }),
    deletePreset: (id) => invoke('deletePreset', { id }),
    importPreset: () => invoke('importPreset'),
    exportPreset: (id, suggestedName) => invoke('exportPreset', { id, suggestedName }),
  };

  document.querySelector('.titlebar').addEventListener('mousedown', (event) => {
    if (event.button !== 0 || event.target.closest('.titlebar-actions')) return;
    if (event.detail === 2) {
      window.plasmaStudio.toggleMaximize();
    } else {
      invoke('dragWindow');
    }
  });
})();
