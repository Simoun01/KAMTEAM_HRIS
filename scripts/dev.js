#!/usr/bin/env node
'use strict';
/**
 * Development: the API and the Vite dev server, together.
 *
 *   npm run dev
 *
 * Express serves the API on 8080. Vite serves the pages on 5173 with hot
 * reloading and proxies /api straight through, so the browser sees a single
 * origin — which matters, because the session cookies are SameSite=Strict and
 * would not be sent across two.
 *
 * Open http://localhost:5173. Both processes stop together.
 */
const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const isWindows = process.platform === 'win32';

const children = [];
let stopping = false;

function run(name, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows        // npm and vite are .cmd shims on Windows
  });

  const prefix = `[${name}]`.padEnd(7);
  const forward = (stream, target) => {
    stream.on('data', chunk => {
      for (const line of String(chunk).split('\n')) {
        if (line.trim()) target.write(`${prefix} ${line}\n`);
      }
    });
  };
  forward(child.stdout, process.stdout);
  forward(child.stderr, process.stderr);

  child.on('exit', code => {
    if (stopping) return;
    console.log(`${prefix} exited (${code}); stopping the other process too.`);
    stopAll(code ?? 0);
  });

  children.push(child);
  return child;
}

function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill(isWindows ? undefined : 'SIGTERM');
  }
  setTimeout(() => process.exit(code), 300).unref();
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

console.log('\nStarting the API on :8080 and the Vite dev server on :5173');
console.log('Open http://localhost:5173 — /api is proxied to the API.\n');

run('api', process.execPath, ['--watch', 'src/server.js'], { PORT: '8080', NO_OPEN: '1' });
run('vite', 'npx', ['vite']);
