const fs = require('fs');
const path = require('path');
const os = require('os');
const { getFullState, applySetting } = require('./cinnamon');
const { saveAndApplyStudioTheme, listStudioThemes, STUDIO_TEMPLATES } = require('./themeStudio');

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.config', 'plasma-studio');
const PRESETS_DIR = path.join(CONFIG_DIR, 'presets');
const INITIAL_BACKUP_FILE = path.join(CONFIG_DIR, 'initial-backup.json');

// Every writable setting from cinnamon.js. New snapshots store the full state,
// and this list is used to verify that a snapshot can restore all of it.
const FULL_STATE_SETTINGS = [
  'themes.global', 'themes.colorScheme', 'themes.plasmaStyle', 'themes.icon',
  'themes.cursor', 'themes.cursorSize', 'themes.windowDecoration', 'themes.gtk',
  'fonts.interface', 'fonts.menu', 'fonts.toolbar', 'fonts.titlebar',
  'fonts.desktop', 'fonts.small',
  'interface.singleClick',
  'panel.position', 'panel.height', 'panel.autohide', 'panel.alignment',
  'windows.focusMode', 'windows.numWorkspaces', 'windows.altTabStyle',
  'windows.buttonLayout',
  'effects.compositing', 'effects.blur', 'effects.wobbly', 'effects.magicLamp',
  'effects.dimInactive', 'effects.slidingPopups',
  'background.pictureUri',
];

const PANEL_RESTORE_KEYS = new Set([
  'panel.position',
  'panel.height',
  'panel.autohide',
  'panel.alignment',
]);

function ensureDirs() {
  fs.mkdirSync(PRESETS_DIR, { recursive: true });
}

function now() {
  return new Date().toISOString();
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readJson(file) {
  const content = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(content);
  } catch {
    throw new Error(`Ungültiges JSON: ${file}`);
  }
}

function writeJson(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function slug(name) {
  let result = '';
  let separator = false;
  for (const ch of String(name ?? '').toLowerCase()) {
    if (/[a-z0-9_-]/.test(ch)) {
      if (separator && result) result += '-';
      result += ch;
      separator = false;
    } else {
      separator = true;
    }
    if (result.length >= 48) break;
  }
  result = result.slice(0, 48);
  const trimmed = result.replace(/^-+|-+$/g, '');
  return trimmed || 'snapshot';
}

function buildSnapshotPayload(name, description, state, studioConfig) {
  const legacy = { ...(state || {}) };
  const panel = state?.panel || {};
  legacy.panel = {
    position: panel.position,
    height: panel.height,
    autohide: panel.autohide,
    alignment: panel.alignment,
  };
  return {
    schemaVersion: 2,
    id: slug(name),
    name: String(name || 'Unbenannter Snapshot').trim(),
    description: String(description || '').trim(),
    createdAt: now(),
    builtin: false,
    fullState: state,
    // Kept for compatibility with older exports and built-in presets.
    state: legacy,
    studioTheme: studioConfig || null,
  };
}

async function ensureInitialBackup(state) {
  ensureDirs();
  if (fs.existsSync(INITIAL_BACKUP_FILE)) {
    try {
      return readJson(INITIAL_BACKUP_FILE);
    } catch {
      // Eine vorhandene (auch defekte) Datei wird nie überschrieben.
      return null;
    }
  }
  const currentState = state || (await getFullState());
  const payload = buildSnapshotPayload(
    'Ursprungszustand (Auto-Backup)',
    'Automatisch beim ersten Start von Plasma Studio gesichert.',
    currentState,
    null
  );
  payload.id = 'initial-backup';
  payload.isBackup = true;
  try {
    fs.writeFileSync(INITIAL_BACKUP_FILE, JSON.stringify(payload, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
    });
    return payload;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return readJson(INITIAL_BACKUP_FILE);
  }
}

function templateConfig(id) {
  const template = STUDIO_TEMPLATES.find((entry) => entry.id === id);
  return template ? template.config : null;
}

function getBuiltinPresets() {
  return [
    {
      id: 'builtin-compact-panel',
      name: 'Kompaktes Panel',
      description: 'Panel unten, 36 px, intelligentes Ausblenden mit Blur',
      accent: '#3daee9',
      builtin: true,
      state: {
        panel: { position: 'bottom', height: 36, autohide: 'intel', alignment: 'fill' },
        effects: { blur: true },
      },
      studioTheme: templateConfig('plasma-breeze-dark'),
    },
    {
      id: 'builtin-buttons-left',
      name: 'Knöpfe links',
      description: 'Fensterknöpfe links, Panel oben (40 px), Nordic Akzent',
      accent: '#88c0d0',
      builtin: true,
      state: {
        panel: { position: 'top', height: 40, autohide: 'false' },
        windows: { buttonLayout: 'XIA:' },
      },
      studioTheme: templateConfig('nordic-frost'),
    },
    {
      id: 'builtin-minimal-focus',
      name: 'Minimal Focus',
      description: 'Schlanke Leiste, Blur und Wackel-Effekt aus',
      accent: '#35c470',
      builtin: true,
      state: {
        panel: { position: 'bottom', height: 32, autohide: 'false' },
        effects: { blur: false, wobbly: false },
      },
      studioTheme: templateConfig('emerald-focus'),
    },
  ];
}

function listPresets() {
  ensureDirs();
  const userPresets = [];
  for (const entry of fs.readdirSync(PRESETS_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const data = readJson(path.join(PRESETS_DIR, entry.name));
      if (isObject(data)) userPresets.push(data);
    } catch {
      // Beschädigte Datei ignorieren.
    }
  }
  userPresets.sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );

  let initialBackup = null;
  if (fs.existsSync(INITIAL_BACKUP_FILE)) {
    try {
      initialBackup = readJson(INITIAL_BACKUP_FILE);
    } catch {
      initialBackup = null;
    }
  }

  return {
    initialBackup,
    userPresets,
    builtinPresets: getBuiltinPresets(),
  };
}

function storeNew(baseId, payload) {
  ensureDirs();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const id =
      attempt === 0
        ? baseId
        : `${baseId}-${Date.now().toString(16)}-${attempt}`;
    payload.id = id;
    const target = path.join(PRESETS_DIR, `${id}.json`);
    try {
      fs.writeFileSync(target, JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        flag: 'wx',
      });
      return payload;
    } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error('Es konnte kein freier Dateiname für den Snapshot gefunden werden.');
}

async function createSnapshot(name, description) {
  if (!String(name ?? '').trim()) {
    throw new Error('Bitte gib dem Snapshot einen Namen.');
  }
  const state = await getFullState();
  const studio = listStudioThemes().find(
    (theme) => state?.themes?.colorScheme === theme.themeName
  );
  const payload = buildSnapshotPayload(name, description, state, studio || null);
  return storeNew(slug(name), payload);
}

function fileNameFor(id) {
  const value = String(id ?? '');
  if (!value || value.length > 96 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('Ungültige Snapshot-ID.');
  }
  return `${value}.json`;
}

function loadPreset(id) {
  if (id === 'initial-backup') {
    return readJson(INITIAL_BACKUP_FILE);
  }
  const builtin = getBuiltinPresets().find((preset) => preset.id === id);
  if (builtin) return builtin;
  return readJson(path.join(PRESETS_DIR, fileNameFor(id)));
}

function validatePreset(payload) {
  if (
    !payload ||
    !['state', 'fullState', 'studioTheme'].some((key) => isObject(payload[key]))
  ) {
    throw new Error('Datei enthält kein gültiges Plasma-Studio-Preset.');
  }
}

async function restoreWith(full, legacy, setValue) {
  const warnings = [];
  const apply = async (key, value) => {
    try {
      await setValue(key, value);
    } catch (err) {
      warnings.push(`${key}: ${err?.message || String(err)}`);
    }
  };

  if (isObject(full) && isObject(legacy)) {
    for (const [sectionName, values] of Object.entries(full)) {
      if (!isObject(values)) continue;
      for (const [name, value] of Object.entries(values)) {
        if (value === null || full[sectionName]?.[name] == null) continue;
        const key = `${sectionName}.${name}`;
        if (key.startsWith('panel.') && !PANEL_RESTORE_KEYS.has(key)) continue;
        await apply(key, value);
      }
    }
    for (const [sectionName, values] of Object.entries(legacy)) {
      if (!isObject(values)) continue;
      for (const [name, value] of Object.entries(values)) {
        if (full[sectionName]?.[name] == null && value !== null) {
          await apply(`${sectionName}.${name}`, value);
        }
      }
    }
  }
  return warnings;
}

async function applyPresetPayload(payload) {
  if (!isObject(payload)) throw new Error('Ungültiges Preset-Format.');
  // Built-in presets only carry the curated "state"; older exports may only
  // carry "fullState". Treat a missing part as empty instead of skipping the
  // whole restore.
  const full = isObject(payload.fullState) ? payload.fullState : {};
  const legacy = isObject(payload.state) ? payload.state : {};
  const warnings = await restoreWith(full, legacy, applySetting);

  if (payload.studioTheme) {
    try {
      await saveAndApplyStudioTheme(payload.studioTheme, true);
    } catch (err) {
      warnings.push(`Studio-Theme: ${err?.message || String(err)}`);
    }
  }

  return { state: await getFullState(), warnings };
}

async function applyPresetById(id) {
  const payload = loadPreset(id);
  validatePreset(payload);
  return applyPresetPayload(payload);
}

function deletePreset(id) {
  if (id === 'initial-backup') {
    throw new Error('Das Ursprungs-Backup kann nicht gelöscht werden.');
  }
  fs.unlinkSync(path.join(PRESETS_DIR, fileNameFor(id)));
  return true;
}

function importPresetFromFile(filePath) {
  const data = readJson(filePath);
  validatePreset(data);
  const rawName = typeof data.name === 'string' && data.name.trim()
    ? data.name
    : path.basename(filePath, path.extname(filePath)) || 'Snapshot';
  data.name = rawName;
  data.builtin = false;
  if (typeof data.createdAt !== 'string') data.createdAt = now();
  return storeNew(slug(rawName), data);
}

function exportPresetToFile(id, targetFilePath) {
  writeJson(targetFilePath, loadPreset(id));
  return true;
}

module.exports = {
  FULL_STATE_SETTINGS,
  CONFIG_DIR,
  PRESETS_DIR,
  INITIAL_BACKUP_FILE,
  slug,
  buildSnapshotPayload,
  applyPresetPayload,
  ensureInitialBackup,
  listPresets,
  createSnapshot,
  applyPresetById,
  deletePreset,
  importPresetFromFile,
  exportPresetToFile,
};
