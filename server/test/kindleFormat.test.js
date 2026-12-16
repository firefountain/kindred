import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createKindleConverter } from '../src/kindleFormat.js';

// Stands in for kindling-cli: writes the arguments it got into the output file.
const FAKE = `#!/usr/bin/env node
const args = process.argv.slice(2);
const before = args[0] === 'build' ? '' : require('fs').readFileSync(args[1], 'utf8');
if (before.includes('fail')) { console.error('no'); process.exit(1); }
if (args.some(arg => arg.startsWith('--cover'))) { console.error('book has no cover'); process.exit(1); }
require('fs').writeFileSync(args[args.indexOf('-o') + 1], before + args.join('|') + '\\n');
`;

function dataDir(t, tool) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-format-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'tools'));
  if (tool) fs.writeFileSync(path.join(dir, 'tools', 'kindling-cli'), tool, { mode: 0o755 });
  return dir;
}

test('an EPUB becomes a Kindle file named and stamped with the shelf details', async t => {
  const toKindle = createKindleConverter(dataDir(t, FAKE), { fetchImage: async () => Buffer.from('jpg') });
  const item = { title: 'The Rising: Uncut', authors: ['Brian Keene'], description: '--not a flag', coverUrl: 'https://covers.example/1.jpg' };
  const file = await toKindle({ fileName: '20eb512a.epub', bytes: Buffer.from('x'), item });
  assert.equal(file.filename, 'The Rising Uncut - Brian Keene.mobi');
  const calls = String(file.bytes);
  assert.match(calls, /^build\|.*--legacy-mobi/);
  assert.match(calls, /--title=The Rising: Uncut\|--author=Brian Keene\|--description=--not a flag/);
  assert.doesNotMatch(calls, /--cover/, 'a book that cannot take a cover is still sent');
});

test('a PDF is sent as it is, and a missing converter is explained', async t => {
  const toKindle = createKindleConverter(dataDir(t));
  assert.equal((await toKindle({ fileName: 'paper.pdf', bytes: Buffer.from('x') })).filename, 'paper.pdf');
  const PATH = process.env.PATH;
  process.env.PATH = '';
  try { await assert.rejects(toKindle({ fileName: 'a.epub', bytes: Buffer.from('x') }), /converter \(kindling-cli\) is not installed/); }
  finally { process.env.PATH = PATH; }
});
