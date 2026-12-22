import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { ROOT } from "../src/config.js";
import { loadExamples } from "../src/docs.js";
import { SandboxPool, strategyKey } from "../src/sandbox/pool.js";
import { runLockstep } from "../src/sim/lockstep.js";
import { checkLate, retryLate } from "./helpers.js";
import fs from "node:fs";
import path from "node:path";

const { examples, problems } = loadExamples(path.join(ROOT, "examples"));
const NAMES = ["wanderer", "forager", "hunter", "patch_bandit", "tit_for_tat", "free_rider", "hunting_friendly_tit_for_tat", "bayes_trader", "kingmaker", "resident"];

let pool;
before(async () => {
  pool = new SandboxPool({ size: 2, config: CONFIG });
  await pool.start();
});
after(() => pool.close());

test("the examples are all there and have complete headers", () => {
  assert.deepEqual(problems, []);
  assert.deepEqual(examples.map((e) => e.slug), NAMES, "the order is the order the docs list them in");
  assert.equal(new Set(examples.map((e) => e.name)).size, examples.length, "names are unique, they label blobs on the leaderboard");
  for (const e of examples) {
    assert.ok(e.name.length <= CONFIG.strategy.maxNameLength, e.slug);
    assert.ok(e.concepts.length >= 1, e.slug);
    assert.ok(Buffer.byteLength(e.source) < CONFIG.strategy.maxSourceBytes, `${e.slug} must fit the upload limit`);
  }
  const levels = new Set(examples.map((e) => e.level));
  assert.ok(levels.has("beginner") && levels.has("intermediate") && levels.has("advanced"), "a ladder from beginner to advanced");
});

test("every example passes the upload checks and the dry run", async () => {
  for (const e of examples) {
    const result = await retryLate(() => pool.check(e.source), checkLate);
    assert.equal(result.ok, true, `${e.slug}: ${JSON.stringify(result.errors)} ${result.run?.error ?? ""}`);
    assert.equal(result.name, e.name, e.slug);

    // Wall-clock time includes whatever delay a busy machine adds, so judge the example by its best
    // of a few runs: an example that is slow when nothing else is running is slow on every run.
    const headroom = CONFIG.strategy.maxCallMs / 2;
    let best = result.run.ms;
    for (let i = 0; i < 4 && best >= headroom; i++) best = Math.min(best, (await pool.check(e.source)).run.ms);
    assert.ok(best < headroom, `${e.slug} should have plenty of headroom, its best of 5 runs took ${best} ms`);
  }
});

test("the examples play a short game together without faults, and trying beats wandering", { timeout: 180_000 }, async () => {
  const strategies = examples.map((e) => ({ slug: e.slug, name: e.name, source: e.source, key: strategyKey(e.source) }));
  const { rows } = await runLockstep({ strategies, copies: 2, seconds: 120, seed: 11, config: CONFIG, pool });
  for (const r of rows) {
    assert.equal(r.removedForFaults, 0, `${r.slug} was removed for faults: ${r.errors.join("; ")}`);
    assert.ok(r.failed <= 3, `${r.slug} had ${r.failed} failed calls: ${r.errors.join("; ")}`);
  }
  const wanderer = rows.find((r) => r.slug === "wanderer");
  const others = rows.filter((r) => r.slug !== "wanderer");
  const mean = others.reduce((sum, r) => sum + r.meanMass, 0) / others.length;
  assert.ok(mean > 1.5 * wanderer.meanMass, `the control (random wandering) should do worst: others ${mean.toFixed(0)}, wanderer ${wanderer.meanMass.toFixed(0)}`);
  assert.ok(wanderer.eaten > 0, "the control gets eaten");
});

test("every complete strategy printed in the README or the docs passes the checks", async () => {
  const files = [path.join(ROOT, "README.md")];
  for (const f of fs.readdirSync(path.join(ROOT, "docs"))) if (f.endsWith(".md")) files.push(path.join(ROOT, "docs", f));
  let found = 0;
  for (const file of files) {
    for (const [, code] of fs.readFileSync(file, "utf8").matchAll(/```python\n([\s\S]*?)```/g)) {
      if (!/^NAME\s*=/m.test(code) || !/def tick\(/.test(code)) continue; // a snippet, not a whole strategy
      found++;
      const result = await retryLate(() => pool.check(code), checkLate);
      assert.equal(result.ok, true, `${path.basename(file)}: ${JSON.stringify(result.errors)} ${result.run?.error ?? ""}\n${code.slice(0, 120)}`);
    }
  }
  assert.ok(found >= 3, `expected the README's two samples and the docs' Greedy sample, found ${found}`);
});
