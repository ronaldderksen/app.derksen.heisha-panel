'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { initialCorrections, adjustCorrections, learningWindow, observeHeating } = require('../lib/slow-learning');

const HOUR = 3600000;

test('all supported targets start at zero and learning propagates only ordering violations', () => {
  const initial = initialCorrections();
  assert.equal(Object.keys(initial).length, 61);
  assert.ok(Object.values(initial).every(value => value === 0));
  const lower = adjustCorrections(initial, 20, -1);
  for (const [target, value] of Object.entries(lower)) assert.equal(value, Number(target) <= 20 ? -1 : 0);
  const higher = adjustCorrections(lower, 21, 1);
  for (const [target, value] of Object.entries(higher)) {
    assert.equal(value, Number(target) <= 20 ? -1 : Number(target) >= 21 ? 1 : 0);
  }
  assert.equal(initial[20], 0);
  assert.equal(adjustCorrections(initial, 20.25, 1), initial);
});

test('corrections always remain monotone and bounded at minus five and plus five', () => {
  let table = initialCorrections();
  for (const target of [20, 21, 10, 30, 5, 35]) {
    for (const delta of [-1, 1]) {
      for (let count = 0; count < 12; count++) {
        table = adjustCorrections(table, target, delta);
        const values = Object.entries(table).sort((a, b) => Number(a[0]) - Number(b[0])).map(entry => entry[1]);
        assert.ok(values.every((value, index) => value >= -5 && value <= 5 && (!index || value >= values[index - 1])));
      }
    }
  }
});

test('learning windows cross midnight and exclude the hour after sunset and before sunrise', () => {
  for (const date of ['2026-12-04T22:00:00Z', '2026-06-21T23:30:00Z', '2026-03-29T00:30:00Z', '2026-10-25T01:30:00Z']) {
    const now = Date.parse(date);
    const window = learningWindow(now, 52.1, 5.1);
    assert.ok(window, date);
    assert.ok(window.start <= now && now < window.end);
    assert.equal(learningWindow(window.start - 1, 52.1, 5.1), null);
    assert.equal(learningWindow(window.start, 52.1, 5.1).start, window.start);
    assert.equal(learningWindow(window.end, 52.1, 5.1), null);
    assert.ok(learningWindow(window.end - 1, 52.1, 5.1));
  }
  assert.equal(learningWindow(Date.parse('2026-12-04T12:00:00Z'), 52.1, 5.1), null);
});

test('missing locations and missing solar events cannot enable learning', () => {
  const now = Date.parse('2026-06-21T22:00:00Z');
  for (const [lat, lon] of [[null, null], [undefined, 5], [NaN, 5], [91, 5], [52, 181], [90, 0], [-90, 0]]) {
    assert.equal(learningWindow(now, lat, lon), null);
  }
});

test('a measured rise, target change, gap, stop or new night restarts the no-rise period', () => {
  const sample = { now: 0, target: 20, temperature: 19, on: true, window: { start: 0, end: 12 * HOUR } };
  const first = observeHeating(null, sample).session;
  for (const change of [
    { now: 1000, temperature: 19.01 }, { now: 1000, target: 21 },
    { now: 91000 }, { now: -1 }, { now: 1000, window: { start: 1, end: 12 * HOUR } },
  ]) {
    const next = observeHeating(first, { ...sample, ...change });
    assert.equal(next.session.since, change.now);
    assert.equal(next.increase, false);
  }
  for (const change of [{ on: false }, { window: null }, { temperature: null }]) {
    assert.equal(observeHeating(first, { ...sample, ...change }).session, null);
  }
  let state = { session: null };
  for (let minute = 0; minute <= 240; minute++) {
    state = observeHeating(state.session, { ...sample, now: minute * 60000 });
    assert.equal(state.increase, minute === 120 || minute === 240);
  }
});
