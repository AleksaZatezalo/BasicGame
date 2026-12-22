import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_BOTS, checkMix, describeBots, mixOf, parseBots, planBots, planFromMix } from "../src/bots.js";
import { ROOT, loadEnv } from "../src/config.js";
import { loadExamples } from "../src/docs.js";
import { createServer } from "../src/server.js";
import { startTestServer, until } from "./helpers.js";

const { examples } = loadExamples(path.join(ROOT, "examples"));
const names = (plan) => plan.map((bot) => bot.name);

test("HOUSE_BOTS as a number: that many bots, cycling through the examples", () => {
  assert.deepEqual(parseBots("30"), { total: 30, mix: null });
  assert.deepEqual(parseBots(" 0 "), { total: 0, mix: null }, "0 means none");
  assert.deepEqual(parseBots(undefined), { total: 20, mix: null }, "unset takes the default");
  assert.deepEqual(parseBots(""), { total: 20, mix: null });
  assert.deepEqual(parseBots(undefined, 7), { total: 7, mix: null });
  assert.deepEqual(parseBots(String(MAX_BOTS)), { total: MAX_BOTS, mix: null });
  assert.throws(() => parseBots(String(MAX_BOTS + 1)), /from 0 to 200/);

  const plan = planBots(parseBots("12"), examples);
  assert.equal(plan.length, 12);
  assert.deepEqual(names(plan).slice(0, examples.length), examples.map((e) => e.name), "one of each example, in the docs order");
  assert.equal(plan[examples.length].slug, examples[0].slug, "and then around again");
  assert.deepEqual(planBots(parseBots("0"), examples), []);
  assert.deepEqual(planBots(parseBots("5"), []), [], "no examples, no bots");
});

test("HOUSE_BOTS as a list: exactly those bots", () => {
  assert.deepEqual(parseBots("hunter:3,forager"), {
    total: 4,
    mix: [
      { slug: "hunter", count: 3 },
      { slug: "forager", count: 1 },
    ],
  });
  assert.deepEqual(parseBots(" Hunter : 2 ").mix, [{ slug: "hunter", count: 2 }], "spaces and capitals are fine");
  assert.deepEqual(parseBots("Hunter:2, hunter:1").mix, [{ slug: "hunter", count: 3 }], "case is ignored and repeats add up");
  assert.deepEqual(parseBots("hunter:0,forager:2").mix, [{ slug: "forager", count: 2 }], "a count of 0 leaves it out");
  assert.deepEqual(parseBots("hunter:0"), { total: 0, mix: [] });
  assert.deepEqual(parseBots("hunter,,forager,").total, 2, "stray commas are fine");

  const plan = planBots(parseBots("tit_for_tat:2,hunter"), examples);
  assert.deepEqual(plan.map((b) => b.slug), ["tit_for_tat", "tit_for_tat", "hunter"]);
  assert.deepEqual(names(plan), ["Tit For Tat", "Tit For Tat", "Hunter"]);
  assert.equal(describeBots(plan), "tit_for_tat ×2, hunter ×1");
  for (const bot of plan) {
    assert.equal(bot.strategy.id, null, "a house bot has no account");
    assert.match(bot.strategy.source, /def tick\(/);
    assert.ok(bot.strategy.key, "it is identified by a hash of its source");
  }
});

test("a bad HOUSE_BOTS says what a good one looks like, and what the examples are", () => {
  for (const bad of ["-3", "20.5", "hunter:x", "hunter:-1", "hunter:2:3", "hu nter", "hunter;forager"]) {
    assert.throws(() => parseBots(bad), /HOUSE_BOTS/, bad);
  }
  assert.throws(() => parseBots("hunter:150,forager:51"), /asks for 201 bots; the most is 200/);
  assert.throws(() => loadEnv({ HOUSE_BOTS: "20 bots" }), /HOUSE_BOTS: "20 bots" is not a bot.*hunter:10/);
  assert.throws(() => planBots(parseBots("hunter,nosuch,alsonot"), examples), /"nosuch", "alsonot", which are not examples\. The examples are: .*hunter/);
  assert.throws(() => planBots(parseBots("nosuch"), examples), /"nosuch", which is not an example/);
  assert.throws(() => planBots(parseBots("many"), examples), /HOUSE_BOTS names "many", which is not an example/, "a word is a bot name, so a misspelt number lands here");
});

test("loadEnv carries the mix to the server", () => {
  assert.deepEqual(
    { n: loadEnv({}).houseBots, mix: loadEnv({}).botMix },
    { n: 20, mix: null },
    "the default is 20 bots of every kind",
  );
  const env = loadEnv({ HOUSE_BOTS: "hunter:4,forager:1" });
  assert.equal(env.houseBots, 5);
  assert.deepEqual(env.botMix, [
    { slug: "hunter", count: 4 },
    { slug: "forager", count: 1 },
  ]);
});

test("the arena starts with the bots it was told to start with", { timeout: 60_000 }, async () => {
  const mix = parseBots("hunter:2,forager,free_rider");
  const logs = [];
  const srv = await startTestServer({ env: { houseBots: mix.total, botMix: mix.mix }, logs });
  try {
    await until(() => srv.host.status().bots === 4, { timeout: 40_000, message: "all four house bots in the arena" });
    const live = [...srv.host.roster.values()];
    assert.ok(live.every((p) => p.bot), "all of them are house bots");
    assert.deepEqual(live.map((p) => p.name).sort(), ["Forager", "Free Rider", "Hunter", "Hunter"]);
    assert.ok(logs.some((l) => /ready: 4 house bots \(hunter ×2, forager ×1, free_rider ×1\)/.test(l)), logs.join("\n"));
  } finally {
    await srv.close();
  }
});

test("a bot that is not an example stops startup before anything is opened", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-bots-"));
  const dbPath = path.join(dir, "arena.db");
  try {
    await assert.rejects(
      createServer({
        env: {
          ...loadEnv({ PORT: "0", DB_PATH: dbPath, HOUSE_BOTS: "hunter,nosuch", SANDBOX_PROCS: "1" }),
          dbPath,
          webDist: path.join(dir, "none"),
        },
        log: () => {},
      }),
      /"nosuch", which is not an example/,
    );
    assert.equal(fs.existsSync(dbPath), false, "no database was created for a server that never started");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a plan can be written as counts and read back", () => {
  const plan = planBots(parseBots("hunter:2,forager,free_rider:3"), examples);
  assert.deepEqual(mixOf(plan), { hunter: 2, forager: 1, free_rider: 3 });
  assert.deepEqual(names(planFromMix({ hunter: 2, forager: 1, free_rider: 3 }, examples).plan), names(plan));
  assert.deepEqual(mixOf([]), {});
});

test("a saved mix that names something that is not an example any more loses only that name", () => {
  const { plan, unknown } = planFromMix({ friendly_tft: 4, hunter: 2 }, examples);
  assert.deepEqual(unknown, ["friendly_tft"]);
  assert.deepEqual(mixOf(plan), { hunter: 2 });
  assert.equal(planFromMix({ hunter: MAX_BOTS + 50 }, examples).plan.length, MAX_BOTS, "never more than the most");
});

test("a mix from a request is checked", () => {
  const slugs = examples.map((e) => e.slug);
  assert.deepEqual(checkMix({ hunter: 3, forager: 0 }, slugs, 10), { mix: { hunter: 3 } }, "zeros are left out");
  assert.deepEqual(checkMix({}, slugs, 10), { mix: {} });
  assert.match(checkMix({ nosuch: 1 }, slugs, 10).error, /"nosuch" is not an example.*hunter/);
  assert.match(checkMix({ hunter: -1 }, slugs, 10).error, /whole number/);
  assert.match(checkMix({ hunter: 1.5 }, slugs, 10).error, /whole number/);
  assert.match(checkMix({ hunter: "3" }, slugs, 10).error, /whole number/, "a count is a number, not text");
  assert.match(checkMix({ hunter: 6, forager: 5 }, slugs, 10).error, /11 bots.*at most 10/);
  for (const bad of [null, undefined, [], "hunter:3", 4]) assert.match(checkMix(bad, slugs, 10).error, /object of counts/);
});
