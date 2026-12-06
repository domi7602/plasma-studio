const test = require('node:test');
const assert = require('node:assert/strict');

const applied = [];
const cinnamonPath = require.resolve('../src/main/cinnamon');
require.cache[cinnamonPath] = {
  id: cinnamonPath,
  filename: cinnamonPath,
  loaded: true,
  exports: {
    getFullState: async () => ({}),
    applySetting: async (key, value) => {
      applied.push([key, value]);
      if (key === 'themes.windowDecoration') throw new Error('Dekoration nicht verfügbar');
    },
    setPanel: async () => {},
    reloadTheme: async () => {},
  },
};

const { applyPresetPayload, FULL_STATE_SETTINGS } = require('../src/main/presets');

test('full snapshots restore every setting and report failures', async () => {
  const fullState = {};
  for (const key of FULL_STATE_SETTINGS) {
    const [section, name] = key.split('.');
    fullState[section] ||= {};
    fullState[section][name] = 'value';
  }
  fullState.themes.global = 'BreezeDark';
  fullState.themes.windowDecoration = 'Missing-Decoration';
  const result = await applyPresetPayload({ fullState, state: {} });

  assert.ok(applied.some(([key, value]) => key === 'themes.global' && value === 'BreezeDark'));
  assert.ok(applied.some(([key, value]) => key === 'panel.alignment' && value === 'value'));
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /themes\.windowDecoration.*Dekoration nicht verfügbar/);
});
