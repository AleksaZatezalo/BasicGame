// What the page needs to follow a sweep that is being worked on. Nothing here is drawn; it is plain so that it can be tested.

// How often the page looks. The numbers are the server's (`lab.dashboard` of GET /api/config); these are what is used
// until it has answered, and for anything it leaves out. server/test/lab.test.js checks that they are the config's.
export const DASHBOARD_DEFAULTS = Object.freeze({ pollSecondsWhileRunning: 2, pollSecondsIdle: 10, sweepListSeconds: 15 });

const positive = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);

/** The intervals, in milliseconds, from the config's `lab.dashboard`, whatever state that is in. */
export function pollingFrom(dashboard) {
  const d = dashboard && typeof dashboard === 'object' ? dashboard : {};
  return {
    busyMs: positive(d.pollSecondsWhileRunning, DASHBOARD_DEFAULTS.pollSecondsWhileRunning) * 1000,
    idleMs: positive(d.pollSecondsIdle, DASHBOARD_DEFAULTS.pollSecondsIdle) * 1000,
    sweepListMs: positive(d.sweepListSeconds, DASHBOARD_DEFAULTS.sweepListSeconds) * 1000,
  };
}

/**
 * What changes whenever a sweep has stored something, or has stopped being worked on: the numbers on screen are
 * fetched again when this differs from what they were made for. A sweep that is being worked on may be answered with
 * numbers from a moment ago (the server does not work them out again at every request); once it stops they are worked
 * out again, and this is what tells the page to ask once more.
 */
export const versionOf = (progress) => (progress ? `${progress.generations}:${progress.runsComplete}:${progress.runsError}:${progress.running ? 'running' : 'idle'}` : '');
