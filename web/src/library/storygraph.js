// Reading StoryGraph's reader-reported moods and pace off a shelf item.

// A mood counts for a book when at least this share of its readers picked it.
export const MOOD_FLOOR = 25;

export function moodsOf(item, floor = MOOD_FLOOR) {
  return Object.entries(item?.storygraph?.moods || {})
    .filter(([, percent]) => percent >= floor)
    .sort((left, right) => right[1] - left[1])
    .map(([mood]) => mood);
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
