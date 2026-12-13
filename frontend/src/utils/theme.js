// Theme preference — "Clinical Tactile Light" (daylight-first, for long hospital shifts).
// Two states, Light <-> Dark. Light is the default; the OS colour scheme is NOT followed.
// The choice is stored in localStorage["smartopd.theme"] ("dark" | "light"); anything else,
// nothing stored or blocked storage -> light. It is applied as <html data-theme="dark|light">.
// index.html applies the stored theme with an inline script before the first paint (same rules),
// and every storage access is wrapped in try/catch (private mode, blocked storage).

export const THEME_KEY = 'smartopd.theme';
export const THEMES = ['dark', 'light'];
export const DEFAULT_THEME = 'light';
export const THEME_LABELS = { dark: 'Dark', light: 'Light' };

function defaultStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Normalises any value to a valid theme: 'dark' stays dark, everything else is light. */
export function normaliseTheme(value) {
  return value === 'dark' ? 'dark' : DEFAULT_THEME;
}

/** The other theme (Light <-> Dark). Unknown input counts as light, so the next one is dark. */
export function nextTheme(theme) {
  return normaliseTheme(theme) === 'dark' ? 'light' : 'dark';
}

/** Stored preference; 'light' when nothing valid is stored or storage is unavailable. */
export function readTheme(storage = defaultStorage()) {
  try {
    return normaliseTheme(storage?.getItem(THEME_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

export function storeTheme(theme, storage = defaultStorage()) {
  try {
    storage?.setItem(THEME_KEY, normaliseTheme(theme));
  } catch {
    /* storage unavailable: the choice lasts for this page view only */
  }
}

/** Sets <html data-theme> (always present, so CSS and the chart observer see every change). */
export function applyTheme(theme, root = globalThis.document?.documentElement) {
  if (!root) return;
  root.dataset.theme = normaliseTheme(theme);
}
