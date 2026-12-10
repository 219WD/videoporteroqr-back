const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_CONFIG,
  parseVersion,
  compareVersions,
  applyConfigPatch,
  requiresExplicitConfirmation,
} = require('../utils/appVersionConfig');

test('semantic version comparison is numeric and handles multi-digit segments', () => {
  assert.equal(compareVersions('1.0.9', '1.0.10'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.99'), 1);
  assert.equal(compareVersions('1.0.10', '1.0.10'), 0);
});

test('semantic versions reject malformed and unsafe numeric segments', () => {
  for (const value of ['1.0', '01.0.0', '1.0.0-beta', '1.0.9007199254740992', '']) {
    assert.equal(parseVersion(value), null, value);
  }
});

test('initial versions are non-blocking, platform-specific and store URLs are fixed to official listings', () => {
  assert.equal(DEFAULT_CONFIG.android.minimumVersion, '0.0.0');
  assert.equal(DEFAULT_CONFIG.ios.minimumVersion, '0.0.0');
  assert.equal(DEFAULT_CONFIG.maintenance.enabled, false);
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    android: { storeUrl: 'https://example.com/fake' },
  }), /ficha oficial/);
  const patched = applyConfigPatch(DEFAULT_CONFIG, {
    android: { latestVersion: '1.0.3', latestBuild: 8 },
  });
  assert.equal(patched.android.latestVersion, '1.0.3');
  assert.equal(patched.ios.latestVersion, '0.0.0');
});

test('invalid bounds, builds, shapes and messages are rejected', () => {
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    ios: { minimumVersion: '1.1.0', latestVersion: '1.0.9' },
  }), /mínima no puede superar/);
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    android: { minimumBuild: 9, latestBuild: 8 },
  }), /mínima no puede superar/);
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    ios: { minimumBuild: -1 },
  }), /builds deben ser enteros/);
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    android: { isProduction: false },
  }), /campos no permitidos/);
  assert.throws(() => applyConfigPatch(DEFAULT_CONFIG, {
    maintenance: { enabled: 'yes' },
  }), /debe ser booleano/);
});

test('maintenance activation and raised minimums require explicit confirmation', () => {
  const maintenance = applyConfigPatch(DEFAULT_CONFIG, { maintenance: { enabled: true } });
  assert.equal(requiresExplicitConfirmation(DEFAULT_CONFIG, maintenance), true);
  const minimum = applyConfigPatch(DEFAULT_CONFIG, { ios: { minimumVersion: '1.0.0', latestVersion: '1.0.0' } });
  assert.equal(requiresExplicitConfirmation(DEFAULT_CONFIG, minimum), true);
  const optional = applyConfigPatch(DEFAULT_CONFIG, { android: { latestVersion: '1.0.3', latestBuild: 8 } });
  assert.equal(requiresExplicitConfirmation(DEFAULT_CONFIG, optional), false);
});
