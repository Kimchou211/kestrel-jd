import assert from 'node:assert/strict';
import test from 'node:test';
import { easternTimeToIso } from '../src/lib/newsEventTime.ts';

test('converts Eastern release wall times using the correct daylight offset', () => {
  assert.equal(easternTimeToIso('2026-12-16T08:30'), '2026-12-16T13:30:00.000Z');
  assert.equal(easternTimeToIso('2026-07-16T08:30'), '2026-07-16T12:30:00.000Z');
});

test('rejects invalid and nonexistent Eastern wall times', () => {
  assert.equal(easternTimeToIso('not-a-date'), null);
  assert.equal(easternTimeToIso('2026-03-08T02:30'), null);
});
