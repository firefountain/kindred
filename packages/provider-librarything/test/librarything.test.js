import test from 'node:test';
import assert from 'node:assert/strict';
import { readTalpa } from '../src/index.js';

test('reads Talpa works, books only, best first', () => {
  const answer = readTalpa({
    request: { developer: { dailyquota: 50, remaining: 48 } },
    response: { results: 3, resultlist: [
      { rank: 1, title: 'The Children of Men', work_id: 1, isbns: ['9780307279903'] },
      { rank: 2, title: 'Children of Men [2006 film]', work_id: 2, isbns: ['9781417069651'] },
      { rank: 3, title: 'A soundtrack', work_id: 3, upcs: ['1'] },
    ] },
  });
  assert.equal(answer.remaining, 48);
  assert.deepEqual(answer.works.map(work => work.title), ['The Children of Men']);
  assert.equal(answer.works[0].url, 'https://www.librarything.com/work/1');
});

test('quota and rate errors ask to wait; a stopping warning shows nothing', () => {
  assert.throws(() => readTalpa({ error: { code: 101 } }), error => error.code === 'busy' && /tomorrow/.test(error.message));
  assert.throws(() => readTalpa({ error: { code: 2 } }), /did not accept/);
  assert.deepEqual(readTalpa({ response: { resultlist: [{ title: 'x', isbns: ['1'] }], warnings: [{ stop: true, wording: 'Unable to display results' }] } }).works, []);
});
