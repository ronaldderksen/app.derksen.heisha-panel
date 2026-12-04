'use strict';

const SunCalc = require('suncalc');

const HOUR = 60 * 60 * 1000;
const MAX_SAMPLE_GAP = 90 * 1000;

function initialCorrections() {
  return Object.fromEntries(Array.from({ length: 61 }, (_, index) => [5 + index / 2, 0]));
}

function adjustCorrections(corrections, target, delta) {
  if (!Object.hasOwn(corrections, target)) return corrections;
  const value = Math.max(-5, Math.min(5, corrections[target] + delta));
  if (value === corrections[target]) return corrections;
  return Object.fromEntries(Object.entries(corrections).map(([temperature, correction]) => [temperature,
    Number(temperature) === target ? value
      : Number(temperature) < target ? Math.min(correction, value) : Math.max(correction, value),
  ]));
}

// Work with absolute solar instants, independent of the host timezone and DST.
function learningWindow(now, latitude, longitude) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const events = [];
  for (let day = -2; day <= 2; day++) {
    const times = SunCalc.getTimes(new Date(now + day * 24 * HOUR), latitude, longitude);
    for (const type of ['sunrise', 'sunset']) {
      const time = times[type]?.getTime();
      if (Number.isFinite(time)) events.push({ type, time });
    }
  }
  events.sort((a, b) => a.time - b.time);
  const sunset = events.findLast(event => event.type === 'sunset' && event.time + HOUR <= now);
  if (!sunset) return null;
  const sunrise = events.find(event => event.type === 'sunrise' && event.time > sunset.time);
  if (!sunrise || now >= sunrise.time - HOUR) return null;
  return { start: sunset.time + HOUR, end: sunrise.time - HOUR };
}

// Any measured rise restarts the two-hour period. Gaps cannot count as evidence.
function observeHeating(previous, { now, target, temperature, on, window }) {
  if (!window || !on || !Number.isFinite(temperature) || !Number.isFinite(target)) {
    return { session: null, increase: false };
  }
  let session = previous;
  if (!session || session.target !== target || session.windowStart !== window.start
    || now < session.lastAt || now - session.lastAt > MAX_SAMPLE_GAP
    || temperature > session.temperature) {
    session = { target, since: now, windowStart: window.start };
  }
  const increase = now - session.since >= 2 * HOUR;
  return {
    session: { ...session, since: increase ? now : session.since, lastAt: now, temperature },
    increase,
  };
}

module.exports = { initialCorrections, adjustCorrections, learningWindow, observeHeating };
