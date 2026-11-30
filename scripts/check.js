#!/usr/bin/env node
'use strict';
/**
 * Pre-flight check: parses every server and browser file, confirms the
 * migrations are present and ordered, then runs the test suite.
 *
 *   npm run check
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let failures = 0;

const list = (directory, extension) => {
  const found = [];
  (function walk(current) {
    if (!fs.existsSync(current)) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (full.endsWith(extension)) found.push(full);
    }
  })(directory);
  return found;
};

const relative = file => path.relative(ROOT, file).split(path.sep).join('/');

/**
 * Parses a file with `node --check`. Browser files are ES modules, and
 * `--check` only reads a file as a module when it ends in .mjs, so those are
 * copied to a scratch file first.
 */
function parse(file, { module: asModule }) {
  let target = file;
  let temporary = null;
  if (asModule) {
    temporary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hris-check-')), path.basename(file) + '.mjs');
    fs.copyFileSync(file, temporary);
    target = temporary;
  }
  try {
    execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' });
    console.log(`  ok    ${relative(file)}`);
    return true;
  } catch (error) {
    const message = String(error.stderr || error.message).split('\n').filter(Boolean).slice(0, 4).join(' | ');
    console.log(`  FAIL  ${relative(file)}: ${message}`);
    failures += 1;
    return false;
  } finally {
    if (temporary) fs.rmSync(path.dirname(temporary), { recursive: true, force: true });
  }
}

console.log('\nServer files');
for (const file of [...list(path.join(ROOT, 'src'), '.js'),
                    ...list(path.join(ROOT, 'api'), '.js'),
                    ...list(path.join(ROOT, 'scripts'), '.js')]) {
  parse(file, { module: false });
}

console.log('\nBrowser files');
for (const file of list(path.join(ROOT, 'app'), '.js')) {
  parse(file, { module: true });
}

console.log('\nMigrations');
const migrations = fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter(name => name.endsWith('.sql'));
if (!migrations.length) {
  console.log('  FAIL  no migrations found');
  failures += 1;
} else if (String(migrations) !== String([...migrations].sort())) {
  console.log('  FAIL  migration file names do not sort in apply order');
  failures += 1;
} else {
  for (const name of migrations) console.log(`  ok    ${name}`);
}

console.log('\nTests');
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tests', 'web', 'run.js')], { stdio: 'inherit' });
} catch {
  failures += 1;
}

if (failures) {
  console.error(`\n${failures} check(s) failed.\n`);
  process.exit(1);
}
console.log('\nAll checks passed.\n');
