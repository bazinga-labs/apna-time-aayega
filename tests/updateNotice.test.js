import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldAnnounceUpdate,
  updateNotificationCopy,
  userFacingNotes,
} from '../src/lib/updateNotice.js';

test('a real version bump is announced', () => {
  assert.equal(shouldAnnounceUpdate({ reason: 'update', previousVersion: '1.0.2' }, '1.0.3'), true);
});

test('a same-version reload is not announced', () => {
  assert.equal(shouldAnnounceUpdate({ reason: 'update', previousVersion: '1.0.3' }, '1.0.3'), false);
});

test('a first install is not announced', () => {
  assert.equal(shouldAnnounceUpdate({ reason: 'install', previousVersion: '1.0.2' }, '1.0.3'), false);
});

test('a Chrome browser update is not announced', () => {
  assert.equal(shouldAnnounceUpdate({ reason: 'chrome_update', previousVersion: '1.0.2' }, '1.0.3'), false);
});

test('an update with no previous version is not announced', () => {
  assert.equal(shouldAnnounceUpdate({ reason: 'update' }, '1.0.3'), false);
});

test('user-facing notes drop the developer tooling section', () => {
  const notes = userFacingNotes(
    ['Changes since v1.0.2', '', 'New', '- A user-facing change', '', 'Developer tooling (not part of the extension)', '- npm run env:check'].join('\n')
  );
  assert.match(notes, /A user-facing change/);
  assert.doesNotMatch(notes, /Developer tooling/);
  assert.doesNotMatch(notes, /env:check/);
});

test('user-facing notes keep the whole file when there is no developer section', () => {
  assert.equal(userFacingNotes('New\n- Hello\n'), 'New\n- Hello');
});

test('the desktop notification names both versions', () => {
  const copy = updateNotificationCopy({ version: '1.0.3', previousVersion: '1.0.2' });
  assert.equal(copy.title, 'Apna Time Aayega updated to 1.0.3');
  assert.equal(copy.message, 'Updated from 1.0.2. Open to see what changed.');
});
