import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const binary = /\.(?:png|webp|jpe?g|gif|ico|woff2?|ttf|mp4|mov)$/i;
const dash = new RegExp([String.fromCodePoint(8212), '\\\\u' + '2014', '&' + 'mdash;',
  '&#' + '8212;', '&#x' + '2014;'].join('|'), 'i');
const retired = ['ir', 'is'].join('');
const branding = new RegExp([retired, '2D' + ' Photo', '3D' + ' Render'].join('|'), 'i');

test('source, documentation and visible copy use current branding and clean punctuation', async () => {
  const files = (await readdir(root)).filter(file => /\.(?:html|mjs|md|json)$/.test(file) || ['.gitignore', 'LICENSE'].includes(file));
  for (const name of ['src', 'scripts', 'launchd', 'docs', 'public', '.github', 'demo']) {
    const entries = await readdir(path.join(root, name), { withFileTypes: true, recursive: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    for (const entry of entries) {
      if (entry.isFile() && !binary.test(entry.name)) files.push(path.relative(root, path.join(entry.parentPath, entry.name)));
    }
  }
  for (const file of files) {
    const text = await readFile(path.join(root, file), 'utf8');
    if (file === 'README.md') assert.doesNotMatch(text, /\b[23]d\b/i, file);
    assert.doesNotMatch(text, dash, file);
    assert.doesNotMatch(text, branding, file);
  }
});

test('production build uses clean punctuation and branding in every emitted asset', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wardrobe-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'output');
  await promisify(execFile)(process.execPath, ['./node_modules/vite/bin/vite.js', 'build', '--outDir', out], {
    cwd: root, env: { ...process.env, WARDROBE_DATA_DIR: path.join(dir, 'data') },
  });
  const files = await readdir(out, { recursive: true, withFileTypes: true });
  for (const ext of ['.js', '.css', '.html']) assert.ok(files.some(file => file.name.endsWith(ext)), ext);
  for (const file of files.filter(file => file.isFile() && !binary.test(file.name))) {
    const text = await readFile(path.join(file.parentPath, file.name), 'utf8');
    assert.doesNotMatch(text, dash, file.name);
    assert.doesNotMatch(text, branding, file.name);
  }
});
