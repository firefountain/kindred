import test from 'node:test';
import assert from 'node:assert/strict';
import { pickBook, readAnswers } from '../src/index.js';

test('picks the book, not the film, and the most answered one', () => {
  const items = [
    { id: 1, name: 'The Rising', ItemTypeId: 15, numRatings: 500, releaseYear: '2003' },
    { id: 2, name: 'The Rising', ItemTypeId: 14, numRatings: 3, releaseYear: '2010' },
    { id: 3, name: 'The Rising', ItemTypeId: 14, numRatings: 71, releaseYear: '2003' },
    { id: 4, name: 'Rising Sun', ItemTypeId: 14, numRatings: 900 },
  ];
  assert.equal(pickBook(items, { title: 'The Rising' }).id, 3);
  assert.equal(pickBook(items, { title: 'The Rising', year: 2010 }).id, 2);
  assert.equal(pickBook(items, { title: 'Nope' }), null);
});

test('splits answers into yes and no by votes', () => {
  const stat = (name, notName, yesSum, noSum) => ({ yesSum, noSum, topic: { id: name, name, notName, TopicCategory: { name: 'Animal Death' } } });
  const answers = readAnswers({ topicItemStats: [stat('a dog dies', 'no dogs die', 6, 1), stat('a cat dies', 'no cats die', 0, 2), stat('snakes', 'no snakes', 0, 0), stat('tie', 'no tie', 1, 1)] });
  assert.deepEqual(answers.yes.map(entry => [entry.name, entry.yes, entry.no]), [['A dog dies', 6, 1]]);
  assert.deepEqual(answers.no.map(entry => entry.name), ['No cats die']);
});
