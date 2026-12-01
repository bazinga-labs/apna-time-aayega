import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STORE_URL, buildShareMessage, mailtoUrl, whatsappUrl } from '../src/lib/share.js';

test('the share message ends with the Chrome Web Store link', () => {
  assert.match(STORE_URL, /^https:\/\/chromewebstore\.google\.com\/detail\/.+\/lfcghbipgldelgpiacbiaaocekjddpof$/);
  assert.ok(buildShareMessage().endsWith(STORE_URL));
});

test('whatsappUrl encodes the message', () => {
  const url = whatsappUrl('Hi & bye? yes');
  assert.equal(url, 'https://wa.me/?text=Hi%20%26%20bye%3F%20yes');
});

test('mailtoUrl encodes subject and body', () => {
  const url = mailtoUrl({ subject: 'A & B', body: 'line one\nhttps://x.test/?a=1' });
  assert.equal(url, 'mailto:?subject=A%20%26%20B&body=line%20one%0Ahttps%3A%2F%2Fx.test%2F%3Fa%3D1');
});

test('mailtoUrl uses the default subject', () => {
  assert.match(mailtoUrl({ body: 'x' }), /^mailto:\?subject=Apna%20Time%20Aayega/);
});
