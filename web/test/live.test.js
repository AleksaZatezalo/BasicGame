import test from 'node:test';
import assert from 'node:assert/strict';
import { DASHBOARD_DEFAULTS, pollingFrom, versionOf } from '../src/lab/live.js';

test('the intervals are the config\'s, in milliseconds', () => {
  assert.deepEqual(pollingFrom({ pollSecondsWhileRunning: 3, pollSecondsIdle: 30, sweepListSeconds: 60 }), { busyMs: 3000, idleMs: 30000, sweepListMs: 60000 });
  assert.deepEqual(pollingFrom({ pollSecondsWhileRunning: 0.5, pollSecondsIdle: 1, sweepListSeconds: 2 }), { busyMs: 500, idleMs: 1000, sweepListMs: 2000 });
});

test('what the config leaves out, or says nonsense about, is the default, so that the page never polls in a tight loop or not at all', () => {
  const defaults = pollingFrom(DASHBOARD_DEFAULTS);
  for (const dashboard of [undefined, null, {}, 'fast', 7, [], { pollSecondsWhileRunning: 0 }, { pollSecondsWhileRunning: -1 }, { pollSecondsWhileRunning: NaN }, { pollSecondsWhileRunning: Infinity }, { pollSecondsWhileRunning: '2' }]) {
    const polling = pollingFrom(dashboard);
    assert.deepEqual(polling, defaults, JSON.stringify(dashboard));
    for (const ms of Object.values(polling)) assert.ok(Number.isFinite(ms) && ms > 0);
  }
  assert.deepEqual(pollingFrom({ pollSecondsIdle: 99 }), { ...defaults, idleMs: 99000 }, 'one number at a time');
});

test('the default intervals are not a tight loop: more often while a sweep is running than when it is not', () => {
  const { busyMs, idleMs, sweepListMs } = pollingFrom(undefined);
  assert.ok(busyMs >= 500);
  assert.ok(busyMs < idleMs);
  assert.ok(sweepListMs >= busyMs);
});

const progress = { generations: 40, runsComplete: 3, runsError: 0, running: true };

test('the version changes when the sweep stores something, and when it stops being worked on', () => {
  const base = versionOf(progress);
  assert.equal(versionOf({ ...progress }), base, 'the same progress is the same version');
  assert.notEqual(versionOf({ ...progress, generations: 41 }), base);
  assert.notEqual(versionOf({ ...progress, runsComplete: 4 }), base);
  assert.notEqual(versionOf({ ...progress, runsError: 1 }), base);
  assert.notEqual(versionOf({ ...progress, running: false }), base, 'the numbers held back while it ran are asked for again once it stops');
  assert.equal(versionOf({ ...progress, rate: 3, etaSeconds: 7, heartbeatMs: 123 }), base, 'what changes all the time without anything being stored does not count');
});

test('there is no version before there is anything', () => {
  assert.equal(versionOf(null), '');
  assert.equal(versionOf(undefined), '');
  assert.notEqual(versionOf(progress), '');
});
