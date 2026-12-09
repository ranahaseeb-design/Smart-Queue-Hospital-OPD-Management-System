// Product page demo and the split-flap token number.
import { describe, expect, it } from 'vitest';
import { heroFrame } from './LandingPage.jsx';
import { flapParts } from '@staff/components/TokenFlap.jsx';

describe('hero token board demo', () => {
  it('serves 13 to 17 while the patient ticket counts down, then calls them', () => {
    expect(heroFrame(0)).toMatchObject({ serving: 'OPD-013', mine: 'OPD-017', ahead: 3, called: false });
    expect(heroFrame(3)).toMatchObject({ serving: 'OPD-016', ahead: 0, called: false });
    expect(heroFrame(4)).toMatchObject({ serving: 'OPD-017', called: true, minutes: 0 });
    expect(heroFrame(5).serving).toBe('OPD-013'); // loops
  });
});

describe('split-flap cells', () => {
  it('makes a cell per letter or digit and keeps separators apart', () => {
    const parts = flapParts('OPD-014');
    expect(parts.filter((p) => !p.sep).map((p) => p.ch).join('')).toBe('OPD014');
    expect(parts.find((p) => p.sep).ch).toBe('-');
  });
  it('turns "_" into an empty cell for a board with no number', () => {
    expect(flapParts('___').every((p) => !p.sep && p.ch === '\u00a0')).toBe(true);
  });
});
