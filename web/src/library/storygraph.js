// Reading StoryGraph's reader-reported moods and pace off a shelf item.

// A mood counts for a book when at least this share of its readers picked it.
export const MOOD_FLOOR = 25;

export function moodsOf(item, floor = MOOD_FLOOR) {
  if (!item?.storygraph?.moods && item?.hardcover?.moods) return hardcoverMoods(item, floor);
  return Object.entries(item?.storygraph?.moods || {})
    .filter(([, percent]) => percent >= floor)
    .sort((left, right) => right[1] - left[1])
    .map(([mood]) => mood);
}

// Hardcover counts readers per mood; a mood counts when it has at least this
// share of the most picked one's votes (and two votes, unless it is the only one).
function hardcoverMoods(item, floor) {
  const entries = Object.entries(item.hardcover.moods || {}).sort((left, right) => right[1] - left[1]);
  const top = entries[0]?.[1] || 0;
  return entries.filter(([, count]) => count * 100 >= top * floor * 2 && (count >= 2 || top < 2)).map(([mood]) => mood);
}

/** "fast", "medium" or "slow": what most readers said, or ''. */
export function paceOf(item) {
  const pace = item?.storygraph?.pace;
  if (!pace) return '';
  return Object.entries(pace).sort((left, right) => right[1] - left[1])[0]?.[0] || '';
}

export function graphicWarnings(item) {
  return (item?.storygraph?.warnings?.graphic || []).length;
}

/** Every mood picked must be one of the book's moods; a pace picked must be its pace. */
export function matchesMood(item, moods = [], paces = []) {
  if (!moods.length && !paces.length) return true;
  if (!item?.storygraph) return false;
  const own = new Set(moodsOf(item));
  return moods.every(mood => own.has(mood)) && (!paces.length || paces.includes(paceOf(item)));
}

export const STATUS_LABEL = { 'to-read': 'To read', 'currently-reading': 'Reading', read: 'Read', 'did-not-finish': 'Did not finish' };

/** One spelling per topic across sources: "zombie themes" and "Zombie themes" are one. */
export const topicName = text => {
  const value = String(text || '').replace(/^[\s\-–"'“”]+|[\s"'“”]+$/g, '').trim();
  return value.charAt(0).toUpperCase() + value.slice(1);
};

/**
 * What is in a book, by source: StoryGraph topics noted as a lot or some of it
 * (passing mentions left out, so "without" means "not much of it"), Hardcover's
 * content warnings, and what most DoesTheDogDie readers answered yes to.
 */
export function topicSources(item) {
  const out = new Map();
  const add = (name, source) => {
    const topic = topicName(name);
    if (!topic) return;
    const key = topic.toLowerCase();
    const entry = out.get(key) || { name: topic, sources: [] };
    if (!entry.sources.includes(source)) entry.sources.push(source);
    out.set(key, entry);
  };
  const notes = item?.storygraph?.warnings || {};
  for (const entry of [...(notes.graphic || []), ...(notes.moderate || [])]) add(entry.name, 'StoryGraph');
  for (const entry of item?.hardcover?.warnings || []) add(entry.name, 'Hardcover');
  for (const entry of item?.ddd?.yes || []) add(entry.name, 'DoesTheDogDie');
  return [...out.values()];
}

export function topicsOf(item) {
  return topicSources(item).map(entry => entry.name);
}

/** Whether any source has said what is in this book. */
export const hasTopicData = item => Boolean(item?.storygraph || item?.hardcover || item?.ddd);

/** with: every topic must be in the book (any one with `any`); without: none of them may be. */
export function matchesTopics(item, { with: wanted = [], without = [], any = false } = {}) {
  if (!wanted.length && !without.length) return true;
  if (!hasTopicData(item)) return !wanted.length;
  const own = new Set(topicsOf(item).map(topic => topic.toLowerCase()));
  const has = topic => own.has(topicName(topic).toLowerCase());
  return (!wanted.length || (any ? wanted.some(has) : wanted.every(has))) && !without.some(has);
}

/** What most readers said for one of StoryGraph's bars: driven, loveable, diverse... */
export function barOf(item, name) {
  const bar = item?.storygraph?.[name];
  if (!bar) return '';
  return Object.entries(bar).sort((left, right) => right[1] - left[1])[0]?.[0] || '';
}
