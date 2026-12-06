const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { fileUriFromPath, fileUriToPath } = require('../src/shared/paths');
const { sanitizeThemeName } = require('../src/main/themeStudio');
const { FULL_STATE_SETTINGS, buildSnapshotPayload } = require('../src/main/presets');

test('file URIs survive spaces, umlauts and URL reserved characters', () => {
  const paths = [
    '/home/dominik/Bilder/Urlaub 2026/#Strand?/IMG_%201.png',
    '/home/dominik/Pictures/München - Bräu.jpg',
    "/home/dominik/Bilder/O'Neill & Söhne.webp",
  ];
  for (const filePath of paths) {
    assert.equal(fileUriToPath(fileUriFromPath(filePath)), filePath);
  }
});

test('theme names cannot resolve to parent directories', () => {
  assert.throws(() => sanitizeThemeName('.'), /Punkt/);
  assert.throws(() => sanitizeThemeName('..'), /Punkt/);
  assert.throws(() => sanitizeThemeName('../BreezeDark'), /Punkt/);
  assert.equal(sanitizeThemeName('Mein Theme!'), 'Mein-Theme');
  assert.equal(sanitizeThemeName(''), 'Plasma-Studio-Custom');
});

test('every writable Plasma setting is covered by snapshot restore', () => {
  const settingsSource = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'main', 'cinnamon.js'),
    'utf8'
  );
  const handled = new Set(
    [...settingsSource.matchAll(/case '([a-zA-Z]+\.[a-zA-Z0-9]+)'/g)].map((m) => m[1])
  );
  assert.deepEqual([...handled].sort(), [...FULL_STATE_SETTINGS].sort());
});

test('new snapshots contain the complete state', () => {
  const state = {};
  for (const key of FULL_STATE_SETTINGS) {
    const [section, name] = key.split('.');
    state[section] ||= {};
    state[section][name] = 'test-value';
  }
  const snapshot = buildSnapshotPayload('Test', '', state, null);
  assert.equal(snapshot.schemaVersion, 2);
  assert.deepEqual(snapshot.fullState, state);
  for (const key of FULL_STATE_SETTINGS) {
    const [section, name] = key.split('.');
    assert.equal(snapshot.fullState[section][name], 'test-value');
  }
});
