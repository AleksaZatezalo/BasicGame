import test from "node:test";
import assert from "node:assert/strict";
import { StrategyMetrics } from "../src/metrics.js";

const T0 = 1_000_000; // a multiple of the 10 s bucket, so windows line up with buckets
const row = (m, now, windowMs, key) => m.report(now, windowMs).rows.get(key);

test("average mass is taken over blob-seconds, so every blob counts for as long as it lived", () => {
  const m = new StrategyMetrics();
  for (let s = 0; s < 60; s++) {
    m.sample(T0 + s * 1000, [
      { key: "a", mass: 100 },
      { key: "a", mass: 300 },
      { key: "b", mass: 50 },
    ]);
  }
  const now = T0 + 59_000;
  assert.equal(row(m, now, 300_000, "a").avgMass, 200);
  assert.equal(row(m, now, 300_000, "b").avgMass, 50);
  assert.equal(row(m, now, 300_000, "a").blobSeconds, 120, "two blobs for sixty seconds");
  assert.equal(row(m, now, 300_000, "a").peak, 300);
});

test("a window only looks at recent time", () => {
  const m = new StrategyMetrics();
  for (let s = 0; s < 120; s++) m.sample(T0 + s * 1000, [{ key: "a", mass: s < 60 ? 100 : 500 }]);
  const now = T0 + 119_000;
  assert.equal(row(m, now, 600_000, "a").avgMass, 300, "ten minutes sees both halves");
  assert.equal(row(m, now, 50_000, "a").avgMass, 500, "fifty seconds sees only the recent half");
});

test("only deaths that are the strategy's own count, and a kill is credited to the killer", () => {
  const m = new StrategyMetrics();
  const now = T0 + 5000;
  m.sample(now, [{ key: "a", mass: 100 }, { key: "b", mass: 100 }]);
  m.death(now, { key: "a", cause: "eaten", age: 100, killerKey: "b" });
  m.death(now, { key: "a", cause: "eaten", age: 50, killerKey: "b" });
  m.death(now, { key: "a", cause: "fault", age: 10 });
  m.death(now, { key: "a", cause: "terminated", age: 999 });
  m.death(now, { key: "a", cause: "removed", age: 999 });
  const a = row(m, now, 60_000, "a");
  assert.equal(a.deaths, 3, "eaten twice and removed once for faults; being terminated or removed by the admin is not a death");
  assert.ok(Math.abs(a.avgLife - 160 / 3) < 1e-9);
  assert.equal(a.faults, 1);
  assert.deepEqual(a.eatenBy, { key: "b", count: 2 });
  assert.equal(row(m, now, 60_000, "b").kills, 2);
  assert.equal(a.kills, 0);
});

test("who is alive now, and how heavy, is reported even when the window has nothing else", () => {
  const m = new StrategyMetrics();
  m.sample(T0, [{ key: "a", mass: 100 }, { key: "a", mass: 300 }]);
  const later = T0 + 3_000_000; // far outside the first bucket
  const r = row(m, later, 1000, "a");
  assert.equal(r.alive, 2);
  assert.equal(r.massNow, 200);
  assert.equal(r.bestNow, 300);
  assert.equal(r.avgMass, null, "no samples in the window, so no average");
  m.clearLive();
  assert.equal(m.report(later, 1000).rows.has("a"), false, "after a restart nobody is alive and the window is empty");
});

test("old buckets are dropped and a stall does not count as a long reading", () => {
  const m = new StrategyMetrics({ keepMs: 60_000 });
  m.sample(T0, [{ key: "a", mass: 100 }]);
  m.sample(T0 + 200_000, [{ key: "a", mass: 400 }]); // 200 s later: the first bucket is past keepMs
  const a = row(m, T0 + 200_000, 3_600_000, "a");
  assert.equal(a.avgMass, 400);
  assert.equal(a.blobSeconds, 5, "a gap of 200 s counts as 5 s at most");
  assert.equal(m.buckets.length, 1);
});

test("coverage says how much of the window there is data for", () => {
  const m = new StrategyMetrics();
  assert.equal(m.report(T0, 900_000).coverageSeconds, 0, "nothing yet");
  m.sample(T0, [{ key: "a", mass: 100 }]);
  assert.equal(m.report(T0 + 240_000, 900_000).coverageSeconds, 240, "four minutes into a 15 minute window");
  assert.equal(m.report(T0 + 2_000_000, 900_000).coverageSeconds, 900, "capped at the window");
});
