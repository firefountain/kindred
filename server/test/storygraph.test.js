import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { configureStoryGraph, readCookies, writeCookies, clearCookies } from '../src/storygraph.js';

test('stores and clears StoryGraph cookies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-'));
  configureStoryGraph(dir);
  assert.equal(readCookies(), '');
  writeCookies('cf_clearance=a; session=b');
  assert.equal(readCookies(), 'cf_clearance=a; session=b');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'storygraph.json'), 'utf8')).cookies, 'cf_clearance=a; session=b');
  clearCookies();
  assert.equal(readCookies(), '');
});
