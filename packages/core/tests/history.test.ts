import { describe, expect, it } from 'vitest';
import { entryFromReport, type CurrentReport } from '@usepolder/current-core';

const axis = (score: number | null) => ({ score, yes: 0, no: 0, na: 0 });
const report = {
  generatedAt: '2026-01-01T00:00:00.000Z',
  totals: { overall: 50, code: 60, design: 40, documentation: null },
  components: [
    { name: 'Button', scores: { code: axis(80), design: axis(40), documentation: axis(null) } },
    { name: 'Tag', scores: { code: axis(40), design: axis(null), documentation: axis(100) } },
  ],
} as unknown as CurrentReport;

describe('entryFromReport', () => {
  it('records each component’s code, design and documentation score', () => {
    const e = entryFromReport(report, ['CO1:x']);
    expect(e.scores).toEqual({ Button: [80, 40, null], Tag: [40, null, 100] });
    expect(e.components).toBe(2);
  });

  it('records the scoring tool’s version when given, and leaves it out otherwise', () => {
    expect(entryFromReport(report, ['CO1:x'], 'abc', '0.6.0')).toMatchObject({ commit: 'abc', tool: '0.6.0' });
    expect('tool' in entryFromReport(report, ['CO1:x'])).toBe(false);
  });
});
