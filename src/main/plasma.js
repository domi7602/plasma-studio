const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const os = require('os');

const execFileAsync = promisify(execFile);

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.config');
const FONT_DEFAULT = 'Noto Sans,10,-1,0,400,0,0,0,0,0,0,0,0,0,0,1';

const PANEL_STATE_SCRIPT = `
var p = panels()[0];
print(JSON.stringify({
  location: p.location,
  height: p.height,
  hiding: p.hiding,
  alignment: p.alignment,
}));
`;

// ---------------------------------------------------------------------------
// Prozess-Helfer
// ---------------------------------------------------------------------------

async function run(program, args) {
  try {
    const { stdout } = await execFileAsync(program, args, {
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const stderr = String(err?.stderr || '').trim();
    throw new Error(stderr || `${program} konnte nicht ausgeführt werden.`);
  }
}

async function qdbus(args) {
  return String(await run('qdbus6', args)).trim();
}

async function runScript(script) {
  return qdbus([
    'org.kde.plasmashell',
    '/PlasmaShell',
    'org.kde.PlasmaShell.evaluateScript',
    script,
  ]);
}

// ---------------------------------------------------------------------------
// KConfig (INI) Lesen/Schreiben
// ---------------------------------------------------------------------------

function parseIni(content) {
  const groups = new Map();
  let current = '';
  for (const rawLine of String(content ?? '').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1);
      if (!groups.has(current)) groups.set(current, new Map());
      continue;
    }
    const equals = line.indexOf('=');
    if (equals < 0) continue;
    const key = line.slice(0, equals).trim();
    const value = line.slice(equals + 1).trim().replace(/\\\$/g, '$');
    if (!groups.has(current)) groups.set(current, new Map());
    groups.get(current).set(key, value);
  }
  return groups;
}

function configPath(file) {
  return path.join(CONFIG_DIR, file);
}

function readValue(file, group, key) {
  try {
    const content = fs.readFileSync(configPath(file), 'utf8');
    return parseIni(content).get(group)?.get(key);
  } catch {
    return undefined;
  }
}

async function writeValue(file, group, key, value) {
  const target = configPath(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    await run('kwriteconfig6', [
      '--file',
      target,
      '--group',
      group,
      '--key',
      key,
      '--notify',
      String(value),
    ]);
  } catch (err) {
    throw new Error(`${file}: ${group}/${key} schreiben: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Einstellungs-Tabelle (Spiegel von settings.rs)
// ---------------------------------------------------------------------------

const textDefault = (value) => ({ kind: 'text', value });
const flagDefault = (value) => ({ kind: 'flag', value });
const integerDefault = (value) => ({ kind: 'int', value });

const SETTINGS = [
  // Themes
  { field: 'themes.global', file: 'kdeglobals', group: 'KDE', key: 'LookAndFeelPackage', default: textDefault('org.kde.breeze.desktop') },
  { field: 'themes.colorScheme', file: 'kdeglobals', group: 'General', key: 'ColorScheme', default: textDefault('BreezeDark') },
  { field: 'themes.plasmaStyle', file: 'plasmarc', group: 'Theme', key: 'name', default: textDefault('default') },
  { field: 'themes.icon', file: 'kdeglobals', group: 'Icons', key: 'Theme', default: textDefault('breeze-dark') },
  { field: 'themes.cursor', file: 'kcminputrc', group: 'Mouse', key: 'cursorTheme', default: textDefault('breeze_cursors') },
  { field: 'themes.cursorSize', file: 'kcminputrc', group: 'Mouse', key: 'cursorSize', default: integerDefault(24) },
  { field: 'themes.windowDecoration', file: 'kwinrc', group: 'org.kde.kdecoration2', key: 'theme', default: textDefault('Breeze') },
  { field: 'themes.gtk', file: 'gtk-3.0/settings.ini', group: 'Settings', key: 'gtk-theme-name', default: textDefault('Breeze') },
  // Fonts
  { field: 'fonts.interface', file: 'kdeglobals', group: 'General', key: 'font', default: textDefault(FONT_DEFAULT) },
  { field: 'fonts.menu', file: 'kdeglobals', group: 'General', key: 'menuFont', default: textDefault(FONT_DEFAULT) },
  { field: 'fonts.toolbar', file: 'kdeglobals', group: 'General', key: 'toolBarFont', default: textDefault(FONT_DEFAULT) },
  { field: 'fonts.titlebar', file: 'kdeglobals', group: 'WM', key: 'activeFont', default: textDefault(FONT_DEFAULT) },
  { field: 'fonts.desktop', file: 'kdeglobals', group: 'General', key: 'desktopFont', default: textDefault(FONT_DEFAULT) },
  { field: 'fonts.small', file: 'kdeglobals', group: 'General', key: 'smallestReadableFont', default: textDefault(FONT_DEFAULT) },
  // Interface
  { field: 'interface.singleClick', file: 'kdeglobals', group: 'KDE', key: 'SingleClick', default: flagDefault(true) },
  // Windows
  { field: 'windows.focusMode', file: 'kwinrc', group: 'Windows', key: 'FocusPolicy', default: textDefault('ClickToFocus') },
  { field: 'windows.numWorkspaces', file: 'kwinrc', group: 'Desktops', key: 'Number', default: integerDefault(1) },
  { field: 'windows.altTabStyle', file: 'kwinrc', group: 'TabBox', key: 'Layout', default: textDefault('thumbnail') },
  // Effects
  { field: 'effects.compositing', file: 'kwinrc', group: 'Compositing', key: 'Enabled', default: flagDefault(true) },
  { field: 'effects.blur', file: 'kwinrc', group: 'Plugins', key: 'blurEnabled', default: flagDefault(true) },
  { field: 'effects.wobbly', file: 'kwinrc', group: 'Plugins', key: 'wobblywindowsEnabled', default: flagDefault(true) },
  { field: 'effects.magicLamp', file: 'kwinrc', group: 'Plugins', key: 'magiclampEnabled', default: flagDefault(true) },
  { field: 'effects.dimInactive', file: 'kwinrc', group: 'Plugins', key: 'diminactiveEnabled', default: flagDefault(false) },
  { field: 'effects.slidingPopups', file: 'kwinrc', group: 'Plugins', key: 'slidingpopupsEnabled', default: flagDefault(true) },
];

const SETTINGS_BY_FIELD = new Map(SETTINGS.map((setting) => [setting.field, setting]));

function decodeFont(raw, fallback) {
  const value = !raw ? fallback : raw;
  const parts = String(value).split(',');
  const family = (parts[0] || 'Noto Sans').trim();
  const sizeRaw = parts.length > 1 ? String(parts[1]).trim() : '';
  const size = sizeRaw !== '' && Number.isFinite(Number(sizeRaw)) ? Number(sizeRaw) : 10;
  const sizeText = Number.isInteger(size) ? String(size) : size.toFixed(1);
  return `${family} ${sizeText}`;
}

function splitFont(value) {
  const str = String(value ?? '');
  const index = str.lastIndexOf(' ');
  if (index > 0) {
    const size = str.slice(index + 1);
    if (size !== '' && Number.isFinite(Number(size))) {
      return [str.slice(0, index).trim(), size];
    }
  }
  return [str.trim(), '10'];
}

function encodeFont(file, group, key, value) {
  const existing = readValue(file, group, key) || FONT_DEFAULT;
  const parts = String(existing).split(',');
  while (parts.length < 15) parts.push('0');
  const [family, size] = splitFont(value);
  parts[0] = family;
  parts[1] = size;
  return parts.join(',');
}

function decodeSetting(setting, raw) {
  const value = raw == null ? '' : String(raw);
  const def = setting.default;
  if (def.kind === 'text') {
    if (setting.field.startsWith('fonts.')) return decodeFont(value, def.value);
    return value === '' ? def.value : value;
  }
  if (def.kind === 'flag') {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return def.value;
  }
  const parsed = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) ? parsed : def.value;
}

function textValue(value) {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new Error('Textwert erwartet.');
  }
  return value;
}

function integerValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Wie Rusts f64::round: von der Null weg runden.
    return Math.sign(value) * Math.round(Math.abs(value));
  }
  throw new Error('Zahl erwartet.');
}

function encodeSetting(setting, value) {
  const def = setting.default;
  if (def.kind === 'text') {
    const text = textValue(value);
    if (setting.field.startsWith('fonts.')) {
      return encodeFont(setting.file, setting.group, setting.key, text);
    }
    return text;
  }
  if (def.kind === 'flag') {
    if (typeof value !== 'boolean') throw new Error('Ein-/Aus-Wert erwartet.');
    return value ? 'true' : 'false';
  }
  return String(integerValue(value));
}

// ---------------------------------------------------------------------------
// Panel (PlasmaShell-Skript)
// ---------------------------------------------------------------------------

async function panelState() {
  let reply = {};
  try {
    reply = JSON.parse(await runScript(PANEL_STATE_SCRIPT)) || {};
  } catch {
    reply = {};
  }
  const hiding =
    reply.hiding === 'autohide' ? 'true' : reply.hiding === 'dock' ? 'intel' : 'false';
  return {
    position: typeof reply.location === 'string' ? reply.location : 'bottom',
    height: Number.isInteger(reply.height) ? reply.height : 44,
    autohide: hiding,
    alignment: typeof reply.alignment === 'string' ? reply.alignment : 'fill',
  };
}

async function setPanel(key, value) {
  let script;
  if (key === 'panel.position') {
    const position = textValue(value);
    if (!['bottom', 'top', 'left', 'right'].includes(position)) {
      throw new Error('Ungültige Leistenposition.');
    }
    script = `panels()[0].location = '${position}';`;
  } else if (key === 'panel.height') {
    const height = Math.max(20, Math.min(96, integerValue(value)));
    script = `panels()[0].height = ${height};`;
  } else if (key === 'panel.autohide') {
    const mode = textValue(value);
    const hiding = mode === 'false' ? 'none' : mode === 'true' ? 'autohide' : mode === 'intel' ? 'dock' : null;
    if (!hiding) throw new Error(`Ungültiger Ausblendmodus: ${mode}`);
    script = `panels()[0].hiding = '${hiding}';`;
  } else if (key === 'panel.alignment') {
    const alignment = textValue(value);
    if (!['fill', 'left', 'center', 'right'].includes(alignment)) {
      throw new Error('Ungültige Ausrichtung.');
    }
    script = `panels()[0].alignment = '${alignment}';`;
  } else {
    throw new Error(`Unbekannte Leisteneinstellung: ${key}`);
  }
  await runScript(script);
}

// ---------------------------------------------------------------------------
// Fensterknöpfe & Wallpaper
// ---------------------------------------------------------------------------

function buttonLayout() {
  const left = readValue('kwinrc', 'org.kde.kdecoration2', 'ButtonsOnLeft') || 'MS';
  const right = readValue('kwinrc', 'org.kde.kdecoration2', 'ButtonsOnRight') || 'IAX';
  return `${left}:${right}`;
}

async function setButtonLayout(layout) {
  const index = layout.indexOf(':');
  if (index < 0) throw new Error('Format links:rechts erwartet.');
  const left = layout.slice(0, index);
  const right = layout.slice(index + 1);
  if (!/^[A-Z]*$/.test(left) || !/^[A-Z]*$/.test(right)) {
    throw new Error('Ungültige Fensterknopf-Belegung.');
  }
  await writeValue('kwinrc', 'org.kde.kdecoration2', 'ButtonsOnLeft', left);
  await writeValue('kwinrc', 'org.kde.kdecoration2', 'ButtonsOnRight', right);
  await applyLive('themes.windowDecoration');
}

function wallpaperUri() {
  try {
    return wallpaperFromContent(
      fs.readFileSync(configPath('plasma-org.kde.plasma.desktop-appletsrc'), 'utf8')
    );
  } catch {
    return '';
  }
}

function wallpaperFromContent(content) {
  const groups = parseIni(content);
  const prefix = 'Containments][';
  const desktopIds = [];
  for (const [group, values] of groups) {
    if (!group.startsWith(prefix)) continue;
    if (group.slice(prefix.length).includes(']')) continue;
    if (values.get('formfactor') !== '0') continue;
    desktopIds.push(group.slice(prefix.length));
  }
  for (const id of desktopIds) {
    const wanted = `${prefix}${id}][Wallpaper][org.kde.image][General`;
    const image = groups.get(wanted)?.get('Image');
    if (image) return image;
  }
  for (const [group, values] of groups) {
    if (!group.includes('[Wallpaper][org.kde.image][General')) continue;
    const image = values.get('Image');
    if (image) return image;
  }
  return '';
}

function percentDecode(value) {
  const bytes = Buffer.from(String(value), 'utf8');
  const out = [];
  let index = 0;
  while (index < bytes.length) {
    const pair = String(value).slice(index + 1, index + 3);
    if (bytes[index] === 0x25 && index + 2 < bytes.length && /^[0-9a-fA-F]{2}$/.test(pair)) {
      out.push(parseInt(pair, 16));
      index += 3;
      continue;
    }
    out.push(bytes[index]);
    index += 1;
  }
  return Buffer.from(out).toString('utf8');
}

async function setWallpaper(uri) {
  const raw = String(uri ?? '');
  const filePath = raw.startsWith('file://') ? percentDecode(raw.slice('file://'.length)) : raw;
  let isFile = false;
  try {
    isFile = fs.statSync(filePath).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) throw new Error('Wallpaper-Datei wurde nicht gefunden.');
  try {
    await run('plasma-apply-wallpaperimage', [filePath]);
  } catch (err) {
    throw new Error(`Wallpaper anwenden: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Live-Anwendung
// ---------------------------------------------------------------------------

async function applyLive(key) {
  const notify = async (kind) => {
    try {
      await qdbus([
        'org.kde.KGlobalSettings',
        '/KGlobalSettings',
        'org.kde.KGlobalSettings.notifyChange',
        kind,
        '0',
      ]);
    } catch {
      // Benachrichtigung ist optional.
    }
  };
  const reconfigureKwin = async () => {
    try {
      await qdbus(['org.kde.KWin', '/KWin', 'org.kde.KWin.reconfigure']);
    } catch {
      // KWin läuft eventuell nicht.
    }
  };

  if (key === 'themes.colorScheme') {
    const name = readValue('kdeglobals', 'General', 'ColorScheme');
    if (name) {
      try {
        await run('plasma-apply-colorscheme', [name]);
      } catch {
        // Fehler beim Live-Anwenden werden wie in der Rust-Referenz ignoriert.
      }
    }
    return;
  }
  if (key === 'themes.global') {
    const name = readValue('kdeglobals', 'KDE', 'LookAndFeelPackage');
    if (name) {
      try {
        await run('plasma-apply-lookandfeel', ['--apply', name]);
      } catch {
        // ignore
      }
    }
    return;
  }
  if (key === 'themes.plasmaStyle') {
    const name = readValue('plasmarc', 'Theme', 'name');
    if (name) {
      try {
        await run('plasma-apply-desktoptheme', [name]);
      } catch {
        // ignore
      }
    }
    return;
  }
  if (key === 'themes.icon') {
    try {
      await run('kbuildsycoca6', ['--noincremental']);
    } catch {
      // ignore
    }
    await notify('4');
    return;
  }
  if (key === 'themes.cursor' || key === 'themes.cursorSize') {
    await notify('5');
    return;
  }
  if (key === 'themes.windowDecoration') {
    await reconfigureKwin();
    return;
  }
  if (key.startsWith('fonts.')) {
    await notify('1');
    return;
  }
  if (key.startsWith('effects.') || key.startsWith('windows.')) {
    await reconfigureKwin();
  }
}

// ---------------------------------------------------------------------------
// Öffentliche Einstellungs-API
// ---------------------------------------------------------------------------

async function getFullState() {
  const state = {};
  for (const setting of SETTINGS) {
    const [section, name] = setting.field.split('.');
    if (!state[section]) state[section] = {};
    state[section][name] = decodeSetting(
      setting,
      readValue(setting.file, setting.group, setting.key)
    );
  }
  state.panel = await panelState();
  if (!state.windows) state.windows = {};
  state.windows.buttonLayout = buttonLayout();
  state.background = { pictureUri: wallpaperUri() };
  return state;
}

async function applySetting(key, value) {
  switch (key) {
    // Themes
    case 'themes.global':
    case 'themes.colorScheme':
    case 'themes.plasmaStyle':
    case 'themes.icon':
    case 'themes.cursor':
    case 'themes.cursorSize':
    case 'themes.windowDecoration':
    case 'themes.gtk':
    // Fonts
    case 'fonts.interface':
    case 'fonts.menu':
    case 'fonts.toolbar':
    case 'fonts.titlebar':
    case 'fonts.desktop':
    case 'fonts.small':
    // Interface
    case 'interface.singleClick':
    // Windows
    case 'windows.focusMode':
    case 'windows.numWorkspaces':
    case 'windows.altTabStyle':
    // Effects
    case 'effects.compositing':
    case 'effects.blur':
    case 'effects.wobbly':
    case 'effects.magicLamp':
    case 'effects.dimInactive':
    case 'effects.slidingPopups': {
      const setting = SETTINGS_BY_FIELD.get(key);
      if (!setting) throw new Error(`Unbekannte Einstellung: ${key}`);
      const encoded = encodeSetting(setting, value);
      await writeValue(setting.file, setting.group, setting.key, encoded);
      if (setting.field === 'themes.gtk') {
        await writeValue('gtk-4.0/settings.ini', setting.group, setting.key, encoded);
      }
      await applyLive(key);
      return true;
    }

    // Panel
    case 'panel.position':
    case 'panel.height':
    case 'panel.autohide':
    case 'panel.alignment':
      await setPanel(key, value);
      return true;

    // Fensterknöpfe & Hintergrund
    case 'windows.buttonLayout':
      await setButtonLayout(textValue(value));
      return true;
    case 'background.pictureUri':
      await setWallpaper(textValue(value));
      return true;

    default:
      if (key.startsWith('panel.')) {
        await setPanel(key, value);
        return true;
      }
      throw new Error(`Unbekannte Einstellung: ${key}`);
  }
}

async function reloadTheme(themeName) {
  const requested = String(themeName ?? '').trim();
  const scheme =
    requested || readValue('kdeglobals', 'General', 'ColorScheme') || 'BreezeDark';
  try {
    await run('plasma-apply-colorscheme', [scheme]);
  } catch (err) {
    throw new Error(`Farbplan anwenden: ${err.message}`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Kataloge (Spiegel von catalogs.rs)
// ---------------------------------------------------------------------------

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function children(root) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => !entry.name.startsWith('.'))
    .map((entry) => path.join(root, entry.name));
}

function metadataName(dir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'));
    const name = value?.KPlugin?.Name ?? value?.Name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    return undefined;
  }
}

function valueInGroup(content, group, key) {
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

function backgroundIsDark(content) {
  const value = valueInGroup(content, 'Colors:Window', 'BackgroundNormal');
  if (!value) return false;
  const channels = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map(Number)
    .filter((number) => Number.isFinite(number));
  return (
    channels.length === 3 &&
    0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2] < 128
  );
}

function rgbHex(value) {
  const parts = String(value ?? '').split(',').map((part) => part.trim());
  if (parts.length !== 3) return null;
  const channels = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const number = Number(part);
    if (number > 255) return null;
    channels.push(number);
  }
  return `#${channels.map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function accent(targetPath, name, scheme) {
  if (scheme) {
    for (const [group, key] of [
      ['Colors:Selection', 'BackgroundNormal'],
      ['General', 'AccentColor'],
      ['Colors:Button', 'DecorationFocus'],
    ]) {
      const value = valueInGroup(scheme, group, key);
      const hex = value ? rgbHex(value) : null;
      if (hex) return hex;
    }
  }
  try {
    const defaults = fs.readFileSync(path.join(targetPath, 'defaults'), 'utf8');
    const schemeName = valueInGroup(defaults, 'kdeglobals', 'ColorScheme');
    if (schemeName) {
      for (const root of ['/usr/share/color-schemes', path.join(HOME, '.local/share/color-schemes')]) {
        try {
          const text = fs.readFileSync(path.join(root, `${schemeName}.colors`), 'utf8');
          const value = valueInGroup(text, 'Colors:Selection', 'BackgroundNormal');
          const hex = value ? rgbHex(value) : null;
          if (hex) return hex;
        } catch {
          // nächster Pfad
        }
      }
    }
  } catch {
    // keine defaults-Datei
  }
  const lower = String(name).toLowerCase();
  const fallback = [
    ['red', '#e82127'],
    ['nord', '#88c0d0'],
    ['emerald', '#35c470'],
    ['blue', '#0c75de'],
    ['purple', '#8c5dd9'],
    ['orange', '#ff7139'],
  ];
  const match = fallback.find(([needle]) => lower.includes(needle));
  return match ? match[1] : '#3daee9';
}

function themeEntry(targetPath, isUser) {
  const parsed = path.parse(targetPath);
  const name = parsed.name || path.basename(targetPath);
  let scheme = null;
  try {
    scheme = fs.readFileSync(targetPath, 'utf8');
  } catch {
    scheme = null;
  }
  const isStudio =
    scheme != null && scheme.split('\n').some((line) => line.trim() === 'X-Plasma-Studio=true');
  const isDark =
    scheme != null ? backgroundIsDark(scheme) : name.toLowerCase().includes('dark');
  return {
    name,
    path: targetPath,
    isUser,
    isDark,
    isStudio,
    accent: accent(targetPath, name, scheme),
  };
}

function scanDirs(roots, keep, displayName) {
  const entries = new Map();
  for (const [root, isUser] of roots) {
    for (const dir of children(root)) {
      if (!keep(dir)) continue;
      const info = themeEntry(dir, isUser);
      const display = displayName(dir);
      if (display) info.name = display;
      entries.set(info.name, info);
    }
  }
  return entries;
}

function sorted(entries) {
  const map = entries instanceof Map ? entries : new Map(Object.entries(entries));
  return Array.from(map.values()).sort((a, b) => {
    if (a.isStudio !== b.isStudio) return a.isStudio ? -1 : 1;
    if (a.isUser !== b.isUser) return a.isUser ? -1 : 1;
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

function scanThemes() {
  const globalThemes = scanDirs(
    [
      ['/usr/share/plasma/look-and-feel', false],
      [path.join(HOME, '.local/share/plasma/look-and-feel'), true],
    ],
    (dir) => isFile(path.join(dir, 'metadata.json')) || isFile(path.join(dir, 'metadata.desktop')),
    (dir) => metadataName(dir) || ''
  );

  const plasmaStyles = scanDirs(
    [
      ['/usr/share/plasma/desktoptheme', false],
      [path.join(HOME, '.local/share/plasma/desktoptheme'), true],
    ],
    (dir) => isFile(path.join(dir, 'metadata.json')) || isFile(path.join(dir, 'metadata.desktop')),
    (dir) => metadataName(dir) || ''
  );

  const colorSchemes = scanDirs(
    [
      ['/usr/share/color-schemes', false],
      [path.join(HOME, '.local/share/color-schemes'), true],
    ],
    (dir) => path.extname(dir) === '.colors',
    (dir) => path.basename(dir, '.colors')
  );

  const windowDecorations = scanDirs(
    [
      ['/usr/share/aurorae/themes', false],
      [path.join(HOME, '.local/share/aurorae/themes'), true],
    ],
    (dir) => isFile(path.join(dir, 'metadata.json')) || isFile(path.join(dir, 'metadata.desktop')),
    (dir) => metadataName(dir) || ''
  );

  const gtk = new Map();
  for (const [root, isUser] of [
    ['/usr/share/themes', false],
    [path.join(HOME, '.themes'), true],
    [path.join(HOME, '.local/share/themes'), true],
  ]) {
    for (const dir of children(root)) {
      if (isDirectory(path.join(dir, 'gtk-3.0')) || isFile(path.join(dir, 'gtk-4.0', 'gtk.css'))) {
        const info = themeEntry(dir, isUser);
        gtk.set(info.name, info);
      }
    }
  }

  return {
    globalThemes: sorted(globalThemes),
    plasmaStyles: sorted(plasmaStyles),
    colorSchemes: sorted(colorSchemes),
    windowDecorations: sorted(windowDecorations),
    gtkThemes: sorted(gtk),
  };
}

function scanIconsAndCursors() {
  const icons = new Map();
  const cursors = new Map();
  const skipIconNames = new Set(['default', 'hicolor', 'locolor', 'LoginIcons']);

  for (const [root, isUser] of [
    ['/usr/share/icons', false],
    [path.join(HOME, '.icons'), true],
    [path.join(HOME, '.local/share/icons'), true],
  ]) {
    for (const dir of children(root)) {
      const info = themeEntry(dir, isUser);
      if (isDirectory(path.join(dir, 'cursors'))) {
        const cursor = { ...info };
        const lower = cursor.name.toLowerCase();
        cursor.isDark = ['dark', 'classic', 'black'].some((needle) => lower.includes(needle));
        cursors.set(cursor.name, cursor);
      }
      if (skipIconNames.has(info.name)) continue;
      try {
        const index = fs.readFileSync(path.join(dir, 'index.theme'), 'utf8');
        if (/^Directories\s*=\s*\S+/m.test(index)) icons.set(info.name, info);
      } catch {
        // kein Icon-Theme
      }
    }
  }

  return { icons: sorted(icons), cursors: sorted(cursors) };
}

async function listSystemFonts() {
  try {
    const { stdout } = await execFileAsync('fc-list', [':', 'family'], {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const set = new Set();
    for (const part of String(stdout).split(/[,\n]/)) {
      const trimmed = part.trim();
      if (trimmed && !trimmed.startsWith('.')) set.add(trimmed);
    }
    return Array.from(set).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  } catch {
    return ['Noto Sans', 'Inter', 'DejaVu Sans', 'Liberation Sans', 'Monospace'];
  }
}

async function getSystemInfo() {
  let desktopVersion = 'KDE Plasma';
  try {
    const { stdout } = await execFileAsync('plasmashell', ['--version'], { timeout: 3000 });
    const version = String(stdout).trim();
    if (version) desktopVersion = version;
  } catch {
    // Das Plasmashell-Binary ist eventuell nicht im PATH.
  }
  return {
    desktopVersion,
    desktop: 'KDE Plasma',
    hostname: os.hostname(),
    user: os.userInfo().username,
    themesDir: path.join(HOME, '.local/share/color-schemes'),
  };
}

module.exports = {
  getFullState,
  applySetting,
  setPanel,
  reloadTheme,
  reloadPlasmaTheme: reloadTheme,
  scanThemes,
  scanIconsAndCursors,
  listSystemFonts,
  getSystemInfo,
  parseIni,
  wallpaperFromContent,
  buttonLayout,
  SETTINGS,
};
