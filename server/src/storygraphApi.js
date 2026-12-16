import express from 'express';
import { MOODS } from '@kindred/provider-storygraph';
import { storyGraphPeek, storyGraphProvider, storyGraphSimilar } from './storygraph.js';

const list = value => String(value || '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);

/** /api/v1/storygraph: shelf fill, two-way sync, taste, discovery. */
export function createStoryGraphRouter({ shelf, store, cache = null }) {
  const router = express.Router();
  const configured = () => Boolean(storyGraphProvider());

  router.get('/status', (_req, res) => res.json({ configured: configured(), ...shelf.status() }));

  router.post('/fill', (req, res) => {
    shelf.fill({ force: req.body?.force === true }).then(() => shelf.sync()).catch(() => {});
    return res.status(202).json(shelf.status());
  });

  router.post('/sync', (_req, res) => {
    shelf.sync().catch(() => {});
    return res.status(202).json(shelf.status());
  });

  // One book, now: used by the book page's "Get from StoryGraph".
  router.post('/items/:libraryId/:itemId', async (req, res) => {
    const item = store.get(req.params.libraryId)?.items?.find(entry => entry.id === req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Book not found' });
    if (!configured()) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    await shelf.fill({ only: [item.id] });
    const updated = store.get(req.params.libraryId).items.find(entry => entry.id === item.id);
    if (!updated.storygraphId) return res.status(404).json({ error: shelf.status().fill.error || 'StoryGraph has no book that matches this title and author.' });
    return res.json({ item: updated });
  });

  router.get('/taste', (_req, res) => {
    const { books, moods, paces } = shelf.taste();
    res.json({ books, moods: moods.slice(0, 8), paces });
  });

  router.get('/for-you', async (_req, res) => {
    if (!configured()) return res.json({ configured: false, books: [] });
    try { return res.json({ configured: true, ...await shelf.forYou({ similar: storyGraphSimilar }) }); }
    catch (error) { return res.status(502).json({ error: error.message }); }
  });

  router.get('/similar/:id', async (req, res) => {
    if (!/^[a-f0-9-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Invalid StoryGraph id' });
    const books = (await shelf.similarFor(req.params.id, { similar: storyGraphSimilar })).slice(0, 12);
    return res.json({ books: books.map(book => ({ id: `sg:${book.id}`, storygraphId: book.id, title: book.title, authors: book.authors, coverUrl: book.coverUrl, url: book.url, why: book.why })) });
  });

  router.get('/moods', async (_req, res) => {
    const sg = storyGraphProvider();
    res.json({ moods: MOODS, paces: ['slow', 'medium', 'fast'], genres: sg ? await sg.genres().catch(() => []) : [] });
  });

  router.get('/discover', async (req, res) => {
    if (!configured()) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    try {
      const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
      const books = await shelf.discover({ moods: list(req.query.moods), paces: list(req.query.paces), genres: list(req.query.genres), all: req.query.any !== '1' }, { page, cache });
      return res.json({ books, page });
    } catch (error) { return res.status(502).json({ error: error.message }); }
  });

  router.get('/peek', async (req, res) => res.json({ book: await storyGraphPeek(req.query.q) }));

  // Adds a book to your StoryGraph To-Read pile, from the Store.
  router.post('/want/:id', async (req, res) => {
    const sg = storyGraphProvider();
    if (!sg) return res.status(409).json({ error: 'Sign in to StoryGraph in Settings first.' });
    try { return res.json(await sg.setStatus(req.params.id, 'to-read')); }
    catch (error) { return res.status(502).json({ error: error.message }); }
  });

  return router;
}
