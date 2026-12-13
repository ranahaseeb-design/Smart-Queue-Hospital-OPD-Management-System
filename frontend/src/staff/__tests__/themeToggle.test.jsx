// ThemeToggle: Light <-> Dark, default light, localStorage persistence and <html data-theme>.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import ThemeToggle, {
  DEFAULT_THEME,
  THEME_KEY,
  applyTheme,
  nextTheme,
  normalizeTheme,
  readTheme,
  saveTheme,
} from '../components/ThemeToggle.jsx';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    map,
  };
}

let storage;
let root;

beforeEach(() => {
  storage = fakeStorage();
  root = { dataset: {} };
  vi.stubGlobal('window', { localStorage: storage });
  vi.stubGlobal('document', { documentElement: root });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ThemeToggle', () => {
  it('has two states: Light <-> Dark, light by default', () => {
    expect(DEFAULT_THEME).toBe('light');
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('system')).toBe('dark'); // legacy value counts as light
  });

  it('stores the choice under smartopd.theme', () => {
    expect(readTheme()).toBe('light');
    saveTheme('dark');
    expect(storage.getItem(THEME_KEY)).toBe('dark');
    expect(readTheme()).toBe('dark');
    saveTheme('light');
    expect(storage.getItem(THEME_KEY)).toBe('light');
    expect(readTheme()).toBe('light');
  });

  it('treats unknown / missing values and storage errors as light', () => {
    expect(normalizeTheme(undefined)).toBe('light');
    storage.setItem(THEME_KEY, 'purple');
    expect(readTheme()).toBe('light');
    storage.setItem(THEME_KEY, 'system');
    expect(readTheme()).toBe('light');
    vi.stubGlobal('window', {
      get localStorage() {
        throw new Error('denied');
      },
    });
    expect(readTheme()).toBe('light');
    expect(() => saveTheme('dark')).not.toThrow();
  });

  it('always applies data-theme (the OS scheme is not followed)', () => {
    applyTheme('dark');
    expect(root.dataset.theme).toBe('dark');
    applyTheme('light');
    expect(root.dataset.theme).toBe('light');
    applyTheme('nonsense');
    expect(root.dataset.theme).toBe('light');
  });

  it('labels the button with the other theme', () => {
    expect(renderToStaticMarkup(<ThemeToggle />)).toContain('aria-label="Switch to dark theme"');
    storage.setItem(THEME_KEY, 'dark');
    expect(renderToStaticMarkup(<ThemeToggle />)).toContain('aria-label="Switch to light theme"');
  });

  it('index.html applies the same rule before first paint', () => {
    const html = readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    expect(html).toContain("localStorage.getItem('smartopd.theme') === 'dark'");
    expect(html).toMatch(/var t = 'light'/);
    expect(html).toMatch(/try \{/);
  });
});
