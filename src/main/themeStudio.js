const fs = require('fs');
const path = require('path');
const os = require('os');
const { reloadTheme } = require('./cinnamon');

const HOME = os.homedir();
// Farbpläne liegen dort, wo Plasma sie einliest.
const USER_THEMES_DIR = path.join(HOME, '.local/share/color-schemes');
const CONFIG_DIR = path.join(HOME, '.config/plasma-studio');
const STUDIO_META_DIR = path.join(CONFIG_DIR, 'studio');

const STUDIO_MARKER = 'X-Plasma-Studio=true';
const BASE_ACCENT = [61, 174, 233];

const DEFAULT_STUDIO_CONFIG = {
  themeName: 'Plasma-Studio-Custom',
  baseVariant: 'dark', // 'dark' | 'light'
  accentColor: '#3daee9',
};

function loadTemplates() {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'native', 'studio-templates.json'), 'utf8')
    );
  } catch {
    return [];
  }
}

const STUDIO_TEMPLATES = loadTemplates();

function sanitizeThemeName(name) {
  const allowed = String(name ?? '')
    .trim()
    .split('')
    .filter((ch) => /[A-Za-z0-9._ -]/.test(ch))
    .join('');
  const namePart = allowed
    .split(/\s+/)
    .filter(Boolean)
    .join('-')
    .slice(0, 48);
  if (namePart.startsWith('.')) {
    throw new Error('Theme-Name darf nicht mit einem Punkt beginnen.');
  }
  return namePart || DEFAULT_STUDIO_CONFIG.themeName;
}

function rgb(hex) {
  const value = String(hex ?? '');
  if (!value.startsWith('#')) return null;
  const digits = value.slice(1);
  if (![3, 6].includes(digits.length) || !/^[0-9a-fA-F]+$/.test(digits)) return null;
  const num = parseInt(digits, 16);
  if (digits.length === 3) {
    return [((num >> 8) & 15) * 17, ((num >> 4) & 15) * 17, (num & 15) * 17];
  }
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function normalizeConfig(rawConfig) {
  const cfg = { ...DEFAULT_STUDIO_CONFIG, ...(rawConfig || {}) };
  const accent = rgb(cfg.accentColor);
  cfg.accentColor = accent
    ? `#${accent.map((n) => n.toString(16).padStart(2, '0')).join('')}`
    : DEFAULT_STUDIO_CONFIG.accentColor;
  if (cfg.baseVariant !== 'light' && cfg.baseVariant !== 'dark') {
    cfg.baseVariant = 'dark';
  }
  return cfg;
}

function baseSchemePath(cfg) {
  const name = cfg.baseVariant === 'light' ? 'BreezeLight' : 'BreezeDark';
  return path.join('/usr/share/color-schemes', `${name}.colors`);
}

function schemeValue(content, group, key) {
  let current = '';
  for (const rawLine of String(content ?? '').split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1);
      continue;
    }
    const equals = line.indexOf('=');
    if (current === group && equals >= 0 && line.slice(0, equals).trim() === key) {
      return line.slice(equals + 1).trim();
    }
  }
  return undefined;
}

function buildScheme(cfg) {
  const basePath = baseSchemePath(cfg);
  let scheme;
  try {
    scheme = fs.readFileSync(basePath, 'utf8');
  } catch {
    throw new Error(`Basis-Farbplan ${basePath} fehlt.`);
  }

  const [r, g, b] = rgb(cfg.accentColor);
  const base = `${BASE_ACCENT[0]}, ${BASE_ACCENT[1]}, ${BASE_ACCENT[2]}`;
  const baseCompact = `${BASE_ACCENT[0]},${BASE_ACCENT[1]},${BASE_ACCENT[2]}`;
  const replacement = `${r}, ${g}, ${b}`;
  const replacementCompact = `${r},${g},${b}`;

  const sourceLines = scheme.split('\n').map((line) => line.replace(/\r$/, ''));
  while (sourceLines.length && sourceLines[sourceLines.length - 1] === '') sourceLines.pop();

  const lines = [];
  let inGeneral = false;
  for (const line of sourceLines) {
    const trimmed = line.trim();
    if (trimmed === '[General]') {
      inGeneral = true;
      lines.push(line);
      continue;
    }
    if (trimmed.startsWith('[')) inGeneral = false;
    if (inGeneral) {
      if (trimmed.startsWith('Name=')) {
        lines.push(`Name=${cfg.themeName}`);
        continue;
      }
      if (trimmed.startsWith('ColorScheme=')) {
        lines.push(`ColorScheme=${cfg.themeName}`);
        continue;
      }
    }
    lines.push(
      line
        .split(baseCompact)
        .join(replacementCompact)
        .split(base)
        .join(replacement)
    );
  }

  return `${lines.join('\n')}\n${STUDIO_MARKER}\n`;
}

function previewScheme(config) {
  return buildScheme(normalizeConfig(config));
}

// Behält die bisherige API für index.js bei: liefert den erzeugten Farbplan als "css".
function generateThemeCss(rawConfig) {
  const config = normalizeConfig(rawConfig);
  return {
    baseDir: baseSchemePath(config),
    css: buildScheme(config),
    config,
  };
}

function saveStudioTheme(rawConfig) {
  const config = normalizeConfig(rawConfig);
  config.themeName = sanitizeThemeName(config.themeName);
  const scheme = buildScheme(config);

  fs.mkdirSync(USER_THEMES_DIR, { recursive: true });
  const target = path.join(USER_THEMES_DIR, `${config.themeName}.colors`);
  fs.writeFileSync(target, scheme, 'utf8');

  fs.mkdirSync(STUDIO_META_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(STUDIO_META_DIR, `${config.themeName}.json`),
    JSON.stringify(config, null, 2),
    'utf8'
  );

  return {
    themeName: config.themeName,
    cssPath: target,
    config,
  };
}

async function saveAndApplyStudioTheme(rawConfig, applyNow = true) {
  const result = saveStudioTheme(rawConfig);
  if (applyNow) {
    await reloadTheme(result.themeName);
  }
  return result;
}

function listStudioThemes() {
  const configs = [];
  let entries = [];
  try {
    entries = fs.readdirSync(USER_THEMES_DIR, { withFileTypes: true });
  } catch {
    return configs;
  }
  for (const entry of entries) {
    if (!entry.name.endsWith('.colors')) continue;
    const target = path.join(USER_THEMES_DIR, entry.name);
    let content;
    try {
      content = fs.readFileSync(target, 'utf8');
    } catch {
      continue;
    }
    if (!content.split('\n').some((line) => line.trim() === STUDIO_MARKER)) continue;

    const themeName = path.basename(entry.name, '.colors');
    const accentRaw = schemeValue(content, 'Colors:Selection', 'BackgroundNormal');
    let accentColor = DEFAULT_STUDIO_CONFIG.accentColor;
    if (accentRaw) {
      const parts = accentRaw
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map(Number);
      if (parts.length === 3 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
        accentColor = `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
      }
    }

    const background = schemeValue(content, 'Colors:Window', 'BackgroundNormal') || '';
    const channels = background
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '')
      .map(Number)
      .filter((number) => Number.isFinite(number));
    const dark =
      channels.length !== 3 ||
      0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2] < 128;

    configs.push({
      themeName,
      baseVariant: dark ? 'dark' : 'light',
      accentColor,
    });
  }
  return configs.sort((a, b) => (a.themeName < b.themeName ? -1 : a.themeName > b.themeName ? 1 : 0));
}

function deleteStudioTheme(themeName) {
  const safeName = sanitizeThemeName(themeName);
  if (safeName !== themeName) throw new Error('Ungültiger Theme-Name.');
  const target = path.join(USER_THEMES_DIR, `${themeName}.colors`);
  let isTheme = false;
  try {
    isTheme = fs.statSync(target).isFile();
  } catch {
    isTheme = false;
  }
  if (!isTheme) throw new Error('Theme wurde nicht gefunden.');
  // Sicherheitsnetz: nur Farbpläne löschen, die Plasma Studio erzeugt hat.
  const content = fs.readFileSync(target, 'utf8');
  if (!content.split('\n').some((line) => line.trim() === STUDIO_MARKER)) {
    throw new Error('Nur von Plasma Studio erstellte Farbpläne können hier gelöscht werden.');
  }
  fs.unlinkSync(target);
  try {
    fs.unlinkSync(path.join(STUDIO_META_DIR, `${themeName}.json`));
  } catch {
    // Metadaten sind optional.
  }
  return true;
}

module.exports = {
  DEFAULT_STUDIO_CONFIG,
  sanitizeThemeName,
  STUDIO_TEMPLATES,
  normalizeConfig,
  previewScheme,
  generateThemeCss,
  saveStudioTheme,
  saveAndApplyStudioTheme,
  listStudioThemes,
  deleteStudioTheme,
  USER_THEMES_DIR,
  CONFIG_DIR,
};
