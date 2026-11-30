import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diffFiles,
  getSeedToken,
  isDevReloadRequested,
  needsExtensionReload,
  seedFromWatcher,
} from '../src/lib/devReload.js';

test('diffFiles reports added, removed, and modified paths', () => {
  const prev = { 'src/a.js': 'h1', 'src/b.js': 'h2', 'src/gone.js': 'h3' };
  const next = { 'src/a.js': 'h1', 'src/b.js': 'changed', 'src/new.js': 'h4' };
  assert.deepEqual(diffFiles(prev, next), ['src/b.js', 'src/gone.js', 'src/new.js']);
});

test('diffFiles returns nothing when fingerprints match', () => {
  assert.deepEqual(diffFiles({ 'src/a.js': 'h1' }, { 'src/a.js': 'h1' }), []);
});

test('needsExtensionReload is true only for background, lib, and manifest changes', () => {
  assert.equal(needsExtensionReload(['src/background.js']), true);
  assert.equal(needsExtensionReload(['src/lib/predictor.js']), true);
  assert.equal(needsExtensionReload(['manifest.json']), true);
  assert.equal(needsExtensionReload(['src/dashboard.js']), false);
  assert.equal(needsExtensionReload(['src/dashboard.css', 'src/popup.html']), false);
});

test('isDevReloadRequested reads the ?devReload flag', () => {
  assert.equal(isDevReloadRequested('?devReload'), true);
  assert.equal(isDevReloadRequested('?devReload=1&x=2'), true);
  assert.equal(isDevReloadRequested(''), false);
  assert.equal(isDevReloadRequested('?tab=settings'), false);
});

test('getSeedToken needs ?devReload and a well-formed #devSeed token', () => {
  const token = 'abcdefghijklmnopqrstuvwx';
  assert.equal(getSeedToken({ search: '?devReload', hash: `#devSeed=${token}` }), token);
  assert.equal(getSeedToken({ search: '', hash: `#devSeed=${token}` }), null);
  assert.equal(getSeedToken({ search: '?devReload', hash: '#devSeed=short' }), null);
  assert.equal(getSeedToken({ search: '?devReload', hash: '' }), null);
});

test('seedFromWatcher saves the fetched settings and reports success', async () => {
  const token = 'abcdefghijklmnopqrstuvwx';
  let requested;
  let saved;
  const ok = await seedFromWatcher({
    search: '?devReload',
    hash: `#devSeed=${token}`,
    fetchImpl: async (url) => {
      requested = url;
      return { ok: true, json: async () => ({ googleMapsApiKey: 'k' }) };
    },
    storage: { set: async (v) => (saved = v) },
  });
  assert.equal(ok, true);
  assert.equal(requested, `http://127.0.0.1:8765/seed?token=${token}`);
  assert.deepEqual(saved, { commuteSettings: { googleMapsApiKey: 'k' } });
});

test('seedFromWatcher does nothing without a token, and fails softly on a rejected request', async () => {
  const never = async () => assert.fail('should not fetch');
  assert.equal(await seedFromWatcher({ search: '?devReload', hash: '', fetchImpl: never }), false);
  const rejected = await seedFromWatcher({
    search: '?devReload',
    hash: '#devSeed=abcdefghijklmnopqrstuvwx',
    fetchImpl: async () => ({ ok: false, status: 403 }),
    storage: { set: never },
  });
  assert.equal(rejected, false);
});

test('unpackedExtensionId matches the ID Chrome gives the extension loaded from this path', async () => {
  const { unpackedExtensionId } = await import('../dev/openBrowser.mjs');
  assert.equal(unpackedExtensionId('/Users/amit/work/apna-time-aayega'), 'hkbkpphlgigpdlipbfbddkpomefeplok');
  assert.match(unpackedExtensionId('/any/path'), /^[a-p]{32}$/);
});
