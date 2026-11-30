#!/usr/bin/env node
/**
 * Dev live-reload watcher for the Apna Time Aayega extension.
 *
 * Usage (from the repo root):  node dev/watch.mjs
 *
 * Watches manifest.json and src/** and serves a content fingerprint at
 * http://127.0.0.1:8765/version. The dashboard tab, opened with ?devReload,
 * polls that endpoint and reloads itself when files change.
 * Zero dependencies, Node 18+.
 */
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffFiles } from '../src/lib/devReload.js';
import { loadTestEnv } from './testEnv.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.DEV_RELOAD_PORT) || 8765;
const POLL_MS = 1000;

async function listWatchedFiles(root) {
  const found = [join(root, 'manifest.json')];
  async function walk(dirAbs) {
    for (const entry of await readdir(dirAbs, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const abs = join(dirAbs, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) found.push(abs);
    }
  }
  await walk(join(root, 'src'));
  return found;
}

async function takeSnapshot() {
  const files = {};
  for (const abs of await listWatchedFiles(ROOT)) {
    try {
      const bytes = await readFile(abs);
      const key = relative(ROOT, abs).split(sep).join('/');
      files[key] = createHash('sha1').update(bytes).digest('hex');
    } catch {
      // File vanished mid-save; the next poll picks it up.
    }
  }
  return files;
}

function fingerprint(files) {
  return createHash('sha1').update(JSON.stringify(Object.entries(files).sort())).digest('hex').slice(0, 12);
}

let current = await takeSnapshot();
let version = fingerprint(current);

async function refresh() {
  try {
    const next = await takeSnapshot();
    const changed = diffFiles(current, next);
    if (changed.length > 0) {
      console.log(`[${new Date().toLocaleTimeString()}] changed: ${changed.join(', ')}`);
    }
    current = next;
    version = fingerprint(next);
  } catch (err) {
    console.error('snapshot failed:', err.message);
  }
}

const timer = setInterval(refresh, POLL_MS);

// One-time hand-over of .test.env settings (used by ./run_tests.sh --browser). Only answers
// when DEV_SEED_TOKEN is set, the request carries that token, and it has not been used yet.
let seedToken = process.env.DEV_SEED_TOKEN || null;

function handleSeed(url, res) {
  const token = url.searchParams.get('token');
  if (!seedToken || token !== seedToken) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('forbidden');
    return;
  }
  seedToken = null;
  try {
    const settings = loadTestEnv();
    res.writeHead(settings ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(settings ?? { error: 'no .test.env' }));
    if (settings) console.log('Sent .test.env settings to the browser (one time).');
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(err.message);
    console.error(err.message);
  }
}

const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  if (url.pathname === '/seed') {
    handleSeed(url, res);
    return;
  }
  if (req.url === '/version') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version, files: current }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use. Is another watcher running?`
      : err.message
  );
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Watching ${ROOT}`);
  console.log(`Live reload endpoint: http://${HOST}:${PORT}/version  (Ctrl+C to stop)`);
});

process.on('SIGINT', () => {
  clearInterval(timer);
  server.close();
  process.exit(0);
});
