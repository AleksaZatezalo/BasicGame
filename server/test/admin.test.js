import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { ROOT } from "../src/config.js";
import { Store } from "../src/db.js";
import { createServer } from "../src/server.js";
import { FORAGER, client, register, sleep, startTestServer, until } from "./helpers.js";

const put = (c, url, body) => c.call("PUT", url, { body });

test("the first account is the admin, and only the admin gets the admin routes", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const anon = client(srv.url);
    assert.equal((await anon.get("/api/admin/dashboard")).status, 401, "logged out");
    assert.equal((await put(anon, "/api/admin/bots/hunter", { count: 1 })).status, 401);

    const boss = await register(srv.url, "boss");
    const guest = await register(srv.url, "guest");
    assert.equal(boss.account.isAdmin, true, "the first to register");
    assert.equal(guest.account.isAdmin, false);
    assert.equal((await boss.c.get("/api/me")).data.account.isAdmin, true);
    assert.equal((await guest.c.get("/api/me")).data.account.isAdmin, false);

    assert.equal((await guest.c.get("/api/admin/dashboard")).status, 403);
    assert.equal((await put(guest.c, "/api/admin/bots/hunter", { count: 1 })).status, 403);
    assert.equal((await put(guest.c, "/api/admin/bots", { mix: { hunter: 1 } })).status, 403);
    assert.equal(srv.host.slots.size, 0, "nothing was changed");

    const viaToken = await anon.get("/api/admin/dashboard", { headers: { authorization: `Bearer ${boss.account.apiToken}` } });
    assert.equal(viaToken.status, 401, "an API token is for uploads; the admin routes want a login");
    assert.equal((await boss.c.get("/api/admin/dashboard")).status, 200);
  } finally {
    await srv.close();
  }
});

test("the admin adds and removes house bots and the arena follows", { timeout: 120_000 }, async () => {
  const srv = await startTestServer({ config: { spawn: { respawnSeconds: 0.2 } } });
  try {
    const { c } = await register(srv.url, "boss");
    const count = (res, slug) => res.data.bots.mix.find((m) => m.slug === slug).count;

    let res = await put(c, "/api/admin/bots/wanderer", { count: 3 });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.bots.total, 3);
    assert.equal(count(res, "wanderer"), 3);
    await until(() => srv.host.status().bots === 3, { timeout: 40_000, message: "three wanderers in the arena" });

    res = await put(c, "/api/admin/bots/forager", { count: 2 });
    assert.equal(res.data.bots.total, 5, "one example's count leaves the others alone");
    await until(() => srv.host.status().bots === 5, { timeout: 20_000, message: "five bots" });
    assert.deepEqual(srv.host.currentMix(), { wanderer: 3, forager: 2 });

    res = await put(c, "/api/admin/bots/wanderer", { count: 1 });
    assert.equal(res.data.bots.total, 3);
    await until(() => srv.host.status().bots === 3, { timeout: 20_000, message: "two wanderers taken out" });
    await sleep(1500); // the respawn delay is 0.2 s here: a removed bot that came back would be back by now
    assert.equal(srv.host.status().bots, 3, "a removed bot does not respawn");
    assert.deepEqual(srv.host.currentMix(), { wanderer: 1, forager: 2 });

    res = await put(c, "/api/admin/bots", { mix: { hunter: 2 } });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(srv.host.currentMix(), { hunter: 2 }, "the mix is replaced as a whole");
    await until(() => srv.host.status().bots === 2 && [...srv.host.players.values()].every((p) => p.name === "Hunter"), { timeout: 20_000, message: "only hunters" });

    res = await put(c, "/api/admin/bots", { mix: {} });
    assert.equal(res.data.bots.total, 0);
    await until(() => srv.host.status().live === 0, { timeout: 20_000, message: "an empty arena" });
  } finally {
    await srv.close();
  }
});

test("a bad request to set the bots is refused and changes nothing", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const { c } = await register(srv.url, "boss");
    await put(c, "/api/admin/bots/hunter", { count: 1 });
    const refused = async (res, status, message) => {
      assert.equal(res.status, status, res.text);
      assert.match(res.data.error, message);
    };
    await refused(await put(c, "/api/admin/bots/nosuch", { count: 1 }), 404, /"nosuch" is not an example.*hunter/);
    await refused(await put(c, "/api/admin/bots/hunter", { count: 1.5 }), 422, /whole number/);
    await refused(await put(c, "/api/admin/bots/hunter", { count: -1 }), 422, /whole number/);
    await refused(await put(c, "/api/admin/bots/hunter", { count: "2" }), 422, /whole number/);
    await refused(await put(c, "/api/admin/bots/hunter", {}), 422, /whole number/);
    await refused(await put(c, "/api/admin/bots/hunter", { count: 201 }), 422, /at most 200/);
    await refused(await put(c, "/api/admin/bots", { mix: ["hunter"] }), 422, /object of counts/);
    await refused(await put(c, "/api/admin/bots", { mix: { hunter: 150, forager: 51 } }), 422, /201 bots/);
    await refused(await c.call("PUT", "/api/admin/bots"), 422, /object of counts/);
    assert.deepEqual(srv.host.currentMix(), { hunter: 1 }, "still what it was");
  } finally {
    await srv.close();
  }
});

test("a bot that is taken away while it is still being placed does not stay in the arena", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    srv.host.setBotCount("wanderer", 1); // asks the worker to place it...
    srv.host.setBotCount("wanderer", 0); // ...and takes it back before the worker has answered
    await until(() => srv.host.pending.size === 0, { message: "the worker's answer" });
    await sleep(1500);
    assert.equal(srv.host.status().live, 0);
    assert.equal(srv.host.roster.size, 0);
  } finally {
    await srv.close();
  }
});

test("the dashboard reports every example, and the strategies in the arena as they play", { timeout: 120_000 }, async () => {
  const srv = await startTestServer();
  try {
    const { c } = await register(srv.url, "boss");
    await put(c, "/api/admin/bots/wanderer", { count: 2 });
    await until(() => srv.host.status().bots === 2, { timeout: 40_000, message: "two wanderers" });

    const dash = await until(
      async () => {
        const r = await c.get("/api/admin/dashboard?window=5m");
        return r.data.rows.find((x) => x.slug === "wanderer")?.avgMass ? r.data : null;
      },
      { timeout: 15_000, message: "the first reading" },
    );
    assert.equal(dash.window, "5m");
    assert.equal(dash.windowSeconds, 300);
    assert.equal(dash.arena.bots, 2);
    assert.equal(dash.arena.capacity, CONFIG.capacity);
    assert.equal(dash.bots.total, 2);
    assert.ok(dash.bots.mix.length >= 10, "every example is listed, so that one with no bots can be added");

    const slugs = dash.rows.filter((r) => r.kind === "house").map((r) => r.slug);
    assert.equal(new Set(slugs).size, slugs.length);
    assert.ok(slugs.includes("hunter") && slugs.includes("wanderer"), "an example with no bots has its row");
    const wanderer = dash.rows.find((r) => r.slug === "wanderer");
    assert.equal(wanderer.bots, 2);
    assert.equal(wanderer.alive, 2);
    assert.ok(wanderer.avgMass > 50 && wanderer.massNow > 50 && wanderer.sampleSeconds >= 1);
    const hunter = dash.rows.find((r) => r.slug === "hunter");
    assert.equal(hunter.alive, 0);
    assert.equal(hunter.avgMass, null, "no blobs, no average");
    const masses = dash.rows.map((r) => r.avgMass ?? -1);
    assert.deepEqual(masses, [...masses].sort((a, b) => b - a), "best first");

    assert.equal((await c.get("/api/admin/dashboard?window=nonsense")).data.window, "15m", "an unknown window is the default");
    assert.equal((await c.get("/api/admin/dashboard?window=1h")).data.windowSeconds, 3600);

    // a player's strategy gets a row of its own
    const player = await register(srv.url, "player1");
    const uploaded = await player.c.post("/api/strategies", { source: FORAGER });
    assert.equal(uploaded.status, 201, uploaded.text);
    assert.equal((await player.c.post("/api/spawn", { strategyId: uploaded.data.strategy.id })).status, 202);
    const row = await until(async () => (await c.get("/api/admin/dashboard")).data.rows.find((r) => r.kind === "player" && r.avgMass), {
      timeout: 15_000,
      message: "the player's row",
    });
    assert.equal(row.owner, "player1");
    assert.equal(row.version, 1);
    assert.equal(row.bots, null, "players' strategies are not bots to set");
    assert.equal(row.alive, 1);
  } finally {
    await srv.close();
  }
});

test("the mix the admin sets is kept, and a start that asks for bots replaces it", { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-persist-"));
  const envFor = (extra = {}) => ({
    port: 0,
    host: "127.0.0.1",
    dbPath: path.join(dir, "arena.db"),
    houseBots: 20, // the default, as loadEnv gives it when nothing is set
    sandboxProcs: 1,
    trustProxy: 0,
    registerLimit: 10_000,
    webDist: path.join(dir, "no-web-build"),
    docsDir: path.join(ROOT, "docs"),
    examplesDir: path.join(ROOT, "examples"),
    ...extra,
  });
  const started = [];
  const start = async (extra) => {
    const logs = [];
    const srv = await createServer({ env: envFor(extra), config: CONFIG, log: (level, message) => logs.push(`${level}: ${message}`) });
    started.push(srv); // closed below even if an assertion fails: a server left running would keep the test process alive
    await srv.ready;
    return { srv, logs };
  };
  try {
    let { srv } = await start({ houseBots: 0 });
    const { c } = await register(srv.url, "boss");
    assert.equal((await put(c, "/api/admin/bots", { mix: { hunter: 2, forager: 1 } })).status, 200);
    await srv.close();

    let run = await start(); // nothing asked for: the admin's mix is used, not the default of 20
    assert.deepEqual(run.srv.host.currentMix(), { hunter: 2, forager: 1 });
    assert.ok(run.logs.some((l) => /ready: 3 house bots \(forager ×1, hunter ×2\).*the mix the admin saved/.test(l)), run.logs.join("\n"));
    await run.srv.close();

    run = await start({ houseBotsSet: true, houseBots: 1, botMix: [{ slug: "wanderer", count: 1 }] }); // --bots wanderer
    assert.deepEqual(run.srv.host.currentMix(), { wanderer: 1 }, "what was asked for on this start wins");
    await run.srv.close();
    const store = new Store(envFor().dbPath);
    assert.equal(store.getSetting("bots"), '{"wanderer":1}', "and is what is kept");
    store.setSetting("bots", JSON.stringify({ friendly_tft: 3, hunter: 1 })); // an example that has since been renamed
    store.close();

    run = await start();
    assert.deepEqual(run.srv.host.currentMix(), { hunter: 1 }, "a name that is not an example is dropped");
    assert.ok(run.logs.some((l) => /^warn: .*"friendly_tft".*is not an example any more/.test(l)), run.logs.join("\n"));
    await run.srv.close();
  } finally {
    await Promise.allSettled(started.map((srv) => srv.close())); // closing twice is fine
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
