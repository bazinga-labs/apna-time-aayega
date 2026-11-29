#!/usr/bin/env node
// Generates CWS_REFRESH_TOKEN for create_release.sh and saves it into .release.env.
//
// Prerequisite: CWS_CLIENT_ID and CWS_CLIENT_SECRET are set in .release.env
// (from a "Desktop app" OAuth client with the Chrome Web Store API enabled).
//
// Usage:  node dev/get_refresh_token.mjs

import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, '.release.env');
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';

function fail(msg) {
  console.error(`error: ${msg}`);
  process.exit(1);
}

if (!existsSync(envPath)) fail('.release.env not found. Run: cp .release.env.example .release.env');
const envText = readFileSync(envPath, 'utf8');

function readVar(name) {
  const m = envText.match(new RegExp(`^\\s*${name}\\s*=\\s*(.*)$`, 'm'));
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
}

const clientId = readVar('CWS_CLIENT_ID');
const clientSecret = readVar('CWS_CLIENT_SECRET');
if (!clientId || !clientSecret) fail('set CWS_CLIENT_ID and CWS_CLIENT_SECRET in .release.env first.');

// Loopback redirect: Desktop-app clients accept http://localhost on any port.
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const redirectUri = `http://localhost:${server.address().port}`;

const authUrl =
  'https://accounts.google.com/o/oauth2/auth?' +
  new URLSearchParams({
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    scope: SCOPE,
    client_id: clientId,
    redirect_uri: redirectUri,
  });

console.log('Open this URL, sign in as the extension owner and approve access:\n');
console.log(authUrl + '\n');
const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
execFile(opener, [authUrl], () => {});

const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timed out after 5 minutes')), 5 * 60 * 1000);
  server.on('request', (req, res) => {
    const url = new URL(req.url, redirectUri);
    const got = url.searchParams.get('code');
    const err = url.searchParams.get('error');
    if (!got && !err) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(got ? 'Done. You can close this tab and go back to the terminal.' : `Authorization failed: ${err}`);
    clearTimeout(timer);
    got ? resolve(got) : reject(new Error(`authorization failed: ${err}`));
  });
}).catch((e) => fail(e.message));
server.close();

const resp = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  }),
});
const data = await resp.json();
if (!data.refresh_token) {
  fail(
    `no refresh token returned: ${JSON.stringify(data)}\n` +
      'If you authorized this client before, revoke it at https://myaccount.google.com/permissions and retry.'
  );
}

const line = `CWS_REFRESH_TOKEN=${data.refresh_token}`;
const updated = /^\s*CWS_REFRESH_TOKEN\s*=.*$/m.test(envText)
  ? envText.replace(/^\s*CWS_REFRESH_TOKEN\s*=.*$/m, line)
  : envText.replace(/\n?$/, '\n') + line + '\n';
writeFileSync(envPath, updated);
console.log('Saved CWS_REFRESH_TOKEN to .release.env');
