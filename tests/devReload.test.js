import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  diffFiles,
  isDevReloadRequested,
  needsExtensionReload,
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
