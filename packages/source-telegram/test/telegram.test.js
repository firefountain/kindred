import assert from 'node:assert/strict';
import test from 'node:test';
import { Api } from 'telegram';
import { normalizeChannel, filenameOf, isPdf, matchesTerms, scanChannels } from '../src/index.js';

function doc(name, mime = 'application/pdf') {
  return { document: { mimeType: mime, size: 100, attributes: [new Api.DocumentAttributeFilename({ fileName: name })] } };
}

test('normalizes channel inputs', () => {
  assert.equal(normalizeChannel('https://t.me/jornais_e_revistas'), 'jornais_e_revistas');
  assert.equal(normalizeChannel('@publico'), 'publico');
  assert.equal(normalizeChannel('t.me/foo/123'), 'foo');
});

test('reads filenames and detects PDFs', () => {
  const message = doc('Publico 12-12-2026.pdf');
  assert.equal(filenameOf(message), 'Publico 12-12-2026.pdf');
  assert.equal(isPdf(message), true);
  assert.equal(isPdf(doc('cover.jpg', 'image/jpeg')), false);
});

test('matches configured terms case-insensitively', () => {
  assert.equal(matchesTerms('PÚBLICO 12 DEZ.pdf', ['publico']), false);
  assert.equal(matchesTerms('Publico 12 dez.pdf', ['publico']), true);
  assert.equal(matchesTerms('Expresso 1000.pdf', ['expresso']), true);
});

test('scan filters by date, pdf and terms', async () => {
  const now = new Date();
  const client = {
    async getMessages(channel) {
      assert.equal(channel, 'canal');
      return [
        { id: 3, date: now, ...doc('Publico hoje.pdf') },
        { id: 2, date: now, ...doc('random.jpg', 'image/jpeg') },
        { id: 1, date: new Date(Date.now() - 10 * 86400000), ...doc('Publico velho.pdf') },
      ];
    },
  };
  const { found, errors } = await scanChannels(client, { channels: ['canal'], terms: ['publico'] }, { sinceDays: 2 });
  assert.equal(errors.length, 0);
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Publico hoje.pdf');
});
