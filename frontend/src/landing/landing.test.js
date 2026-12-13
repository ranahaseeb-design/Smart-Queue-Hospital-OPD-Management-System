// Product page demo and the split-flap token number.
import { describe, expect, it } from 'vitest';
import { heroFrame, summariseFeeds, waitOptions, waitText } from './LandingPage.jsx';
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

describe('live wait panel data', () => {
  const feed = (id, name, depts, rooms) => ({
    branch: { id, name, address: `${name}, Lahore`, latitude: 31.5, longitude: 74.3 },
    generatedAt: '2026-12-11T10:05:00+05:00',
    departments: depts.map(([specialty, waiting, wait]) => ({ name: `${specialty} OPD`, specialty, waiting, estimatedWaitMinutes: wait })),
    servicePoints: rooms.map(([doctorName, waiting]) => ({ type: 'OPD', doctorName, waiting, estimateModelVersion: 'rf-test' })),
  });
  const summary = summariseFeeds([
    feed(1, 'Model Town', [['General Medicine', 5, 40], ['ENT', 0, 2]], [['Dr. A', 5], ['Dr. B', 0]]),
    feed(2, 'Gulberg', [['General Medicine', 1, 9]], [['Dr. C', 1], [null, 0]]),
    feed(3, 'Johar Town', [['General Medicine', 2, null]], [['Dr. D', 2]]),
  ]);

  it('summarises each branch from its public feed', () => {
    expect(summary.branches.map((b) => [b.name, b.waiting, b.doctorsToday, b.bestWait])).toEqual([
      ['Model Town', 5, 2, 2],
      ['Gulberg', 1, 1, 9],
      ['Johar Town', 2, 1, null],
    ]);
    expect(summary.specialties).toEqual(['ENT', 'General Medicine']);
    expect(summary.modelVersion).toBe('rf-test');
  });

  it('ranks branches by predicted wait, marks the shortest and puts unknown or absent ones last', () => {
    const gm = waitOptions(summary, 'General Medicine');
    expect(gm.map((r) => [r.name, r.best])).toEqual([['Gulberg', true], ['Model Town', false], ['Johar Town', false]]);
    const ent = waitOptions(summary, 'ENT');
    expect(ent[0]).toMatchObject({ name: 'Model Town', best: true });
    expect(ent.slice(1).every((r) => !r.offered)).toBe(true);
  });

  it('words a wait the way the panel shows it', () => {
    expect([waitText(null), waitText(3), waitText(14.4)]).toEqual(['—', 'under 5 min', '~14 min']);
  });
});
