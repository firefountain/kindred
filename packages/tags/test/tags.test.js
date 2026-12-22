import test from 'node:test';
import assert from 'node:assert/strict';
import { bookTags, keyOf, spellingsOf, standardAbout, standardContent, standardPick } from '../src/index.js';

test('one key for every spelling', () => {
  assert.equal(keyOf('Zombies'), keyOf('zombie'));
  assert.equal(keyOf('Post-Apocalyptic'), keyOf('post apocalyptic'));
  assert.equal(keyOf('- "violence"'), 'violence');
});

test('about: aliases, compounds, young adult, junk', () => {
  assert.deepEqual(standardAbout('Dystopias'), ['Dystopian']);
  assert.deepEqual(standardAbout('Fiction / Horror / Zombies'), ['Horror', 'Zombies']);
  assert.deepEqual(standardAbout('Science Fiction & Fantasy'), ['Science Fiction', 'Fantasy']);
  assert.deepEqual(standardAbout('Action & Adventure Fiction for Young Adults'), ['Young Adult', 'Adventure']);
  assert.deepEqual(standardAbout('Family & Relationships in Young Adult Fiction'), ['Young Adult', 'Family']);
  assert.deepEqual(standardAbout('Genre.Fantasy'), ['Fantasy']);
  assert.deepEqual(standardAbout('Action & Abenteuer'), ['Adventure']);
  for (const junk of ['src-goodreads', 'owned-epub', 'Calibre Import', 'Fiction', 'General', 'audiobook', 'アクション・冒険', 'Plot driven', 'dark']) assert.deepEqual(standardAbout(junk), [], junk);
  assert.deepEqual(standardAbout('Foster care'), [{ other: 'Foster Care' }]);
});

test('content: standard names, qualifiers and DoesTheDogDie questions', () => {
  assert.deepEqual(standardContent('suicide'), ['Suicide']);
  assert.deepEqual(standardContent('Suicide (mentioned)'), ['Suicide']);
  assert.deepEqual(standardContent('Mentions of rape'), ['Sexual assault']);
  assert.deepEqual(standardContent('An animal dies'), ['Animal death']);
  assert.deepEqual(standardContent("There's blood/gore"), ['Gore', 'Blood']);
  assert.deepEqual(standardContent('emic/Epidemic'), ['Pandemic/Epidemic']);
  assert.deepEqual(standardContent('A plane crashes'), ['A plane crashes']);
  assert.deepEqual(standardContent('Fated mates'), []);
  assert.deepEqual(standardContent('spice 4/5'), []);
});

test('a book: merged by name, with sources and what each said', () => {
  const tags = bookTags({
    tags: ['Horror', 'Zombie fiction'],
    hardcover: { genres: [{ name: 'Horror' }], tags: [{ name: 'owned' }], warnings: [{ name: 'animal death' }, { name: 'Gore' }] },
    storygraph: { warnings: { graphic: [{ name: 'Gore' }], moderate: [] } },
    ddd: { yes: [{ name: 'A dog dies' }, { name: 'A plane crashes' }] },
  });
  assert.deepEqual(tags.about.map(entry => [entry.name, entry.sources]), [['Horror', ['Book details', 'Hardcover']], ['Zombies', ['Book details']]]);
  const animal = tags.content.find(entry => entry.name === 'Animal death');
  assert.deepEqual(animal.sources, ['Hardcover', 'DoesTheDogDie']);
  assert.deepEqual(animal.details, ['A dog dies']);
  assert.deepEqual(tags.content.find(entry => entry.name === 'Gore').sources, ['StoryGraph', 'Hardcover']);
  assert.equal(tags.content.at(-1).name, 'A plane crashes');
  assert.equal(tags.content.at(-1).standard, false);
});

test('spellings to ask a source with, and picks saved before', () => {
  assert.ok(spellingsOf('Post-Apocalyptic').includes('post apocalyptic'));
  assert.ok(spellingsOf('Suicide').includes('suicide attempt'));
  assert.deepEqual(spellingsOf('Whatever'), ['Whatever']);
  assert.equal(standardPick('zombie'), 'Zombies');
  assert.equal(standardPick('animal death'), 'Animal death');
});

test('a search in plain words', async () => {
  const { parseQuery, fitOf } = await import('../src/index.js');
  const pick = parsed => ({ about: parsed.about, with: parsed.with, without: parsed.without, moods: parsed.moods, paces: parsed.paces, length: parsed.length, like: parsed.like });
  assert.deepEqual(pick(parseQuery('end of world book with sexual themes')), { about: ['Post-Apocalyptic'], with: ['Sexual content'], without: [], moods: [], paces: [], length: '', like: '' });
  assert.deepEqual(pick(parseQuery('dark zombie book, no rape, short')), { about: ['Zombies'], with: [], without: ['Sexual assault'], moods: ['dark'], paces: [], length: 'short', like: '' });
  assert.deepEqual(pick(parseQuery('something like The Road but with more hope')), { about: [], with: [], without: [], moods: ['hopeful'], paces: [], length: '', like: 'The Road' });
  assert.deepEqual(pick(parseQuery('fast-paced sci-fi without gore')), { about: ['Science Fiction'], with: [], without: ['Gore'], moods: [], paces: ['fast'], length: '', like: '' });
  assert.deepEqual(parseQuery('a book about midwives in Patagonia').rest, ['patagonia']);

  const midwife = { about: [{ name: 'Post-Apocalyptic' }, { name: 'Feminism' }], content: [{ name: 'Sexual content' }, { name: 'Pandemic/Epidemic' }] };
  assert.equal(fitOf(midwife, parseQuery('end of the world with sexual themes')).fits, true);
  assert.equal(fitOf(midwife, parseQuery('plague book')).fits, true);
  assert.deepEqual(fitOf(midwife, parseQuery('end of the world, no sex')).clash, ['Sexual content']);
  assert.deepEqual(fitOf(midwife, parseQuery('zombies after the end')).missing, ['Zombies']);
});
