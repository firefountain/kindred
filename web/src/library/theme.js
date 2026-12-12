// Light, dark, or whatever the computer uses. The colours are light-dark()
// pairs, so setting color-scheme on the page is all it takes.
const KEY = 'kindred-theme';

export function savedTheme() {
  try { return ['light', 'dark'].includes(localStorage.getItem(KEY)) ? localStorage.getItem(KEY) : 'system'; } catch { return 'system'; }
}
export function applyTheme(theme = savedTheme()) {
  document.documentElement.style.colorScheme = theme === 'system' ? '' : theme;
}
export function saveTheme(theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* private window: lasts until reload */ }
  applyTheme(theme);
}
