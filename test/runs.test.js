import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collapse, expand } from '../src/site/lib/runs.js';

const p = (day, unit, version = 'A') => ({ day, unit, standingCharge: 40, version });
const file = (days, own = []) => ({
  electricity: { days, versions: { A: { exitFee: 75, days: own } } },
  gas: { days: [], versions: {} },
  next: null,
});

test('collapse keeps one run per change of any value, null days included, and expand restores every day', () => {
  const days = [
    p('2026-02-27', 20),
    p('2026-02-28', 20),
    p('2026-03-01', null, null),
    p('2026-03-02', null, null),
    p('2026-03-03', 20),
    p('2026-03-04', 20, 'B'),
  ];
  const f = file(days, days.slice(0, 2));
  const stored = collapse(f);
  assert.deepEqual(
    stored.electricity.runs.map((r) => r.from),
    ['2026-02-27', '2026-03-01', '2026-03-03', '2026-03-04'],
  );
  assert.equal(stored.electricity.end, '2026-03-05');
  assert.deepEqual(stored.electricity.versions.A, {
    exitFee: 75,
    runs: [{ from: '2026-02-27', unit: 20, standingCharge: 40, version: 'A' }],
    end: '2026-03-01',
  });
  assert.deepEqual(stored.gas, { runs: [], end: null, versions: {} });
  assert.deepEqual(expand(JSON.parse(JSON.stringify(stored))), f);
});

test('collapse refuses a gap or a repeated day, which runs cannot hold', () => {
  assert.throws(() => collapse(file([p('2026-03-01', 20), p('2026-03-03', 20)])), /want 2026-03-02/);
  assert.throws(() => collapse(file([p('2026-03-01', 20), p('2026-03-01', 20)])), /want 2026-03-02/);
});
