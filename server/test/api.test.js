import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { CRASHER, FORAGER, checkLate, client, openSocket, register, retryLate, startTestServer, sleep, until } from "./helpers.js";

let srv;
let base;
before(async () => {
  srv = await startTestServer({ config: { spawn: { respawnSeconds: 0.6 } } });
  base = srv.url;
});
after(() => srv.close());

const upload = async (c, source) => {
  const res = await c.post("/api/strategies", { source });
  assert.ok(res.status === 201 || res.status === 200, `upload: ${res.status} ${res.text}`);
  return res.data.strategy;
};

test("public endpoints describe the game", async () => {
  const c = client(base);
  const config = await c.get("/api/config");
  assert.equal(config.status, 200);
  assert.equal(typeof config.data.configVersion, "number");
  assert.equal(config.data.config.world.width, 3000);
  const status = await c.get("/api/status");
  assert.equal(status.data.arena.ready, true);
  assert.equal((await c.get("/api/nope")).status, 404);
  assert.equal((await c.get("/api/nope")).data.error, "Not found");
  assert.match(config.headers.get("content-security-policy"), /default-src 'self'/);
  assert.equal(config.headers.get("x-content-type-options"), "nosniff");
  assert.equal(config.headers.get("cache-control"), "no-store");
});

test("accounts: registration rules, sessions, login, logout and tokens", async () => {
  const c = client(base);
  for (const [body, field] of [
    [{ handle: "ab", password: "long enough password" }, "handle"],
    [{ handle: "bad name!", password: "long enough password" }, "handle"],
    [{ handle: "fine_name", password: "short" }, "password"],
    [{ handle: "fine_name", password: "x".repeat(129) }, "password"],
    [{}, "handle"],
  ]) {
    const res = await c.post("/api/register", body);
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.equal(res.data.field, field);
  }

  const res = await c.post("/api/register", { handle: "Alice_1", password: "correct horse battery" });
  assert.equal(res.status, 201);
  assert.equal(res.data.account.handle, "Alice_1");
  assert.match(res.data.account.apiToken, /^ba_[0-9a-f]{48}$/);
  assert.equal(res.data.state.status, "idle");
  const cookie = res.headers.getSetCookie()[0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.equal(JSON.stringify(res.data).includes("pw_hash"), false);

  assert.equal((await client(base).post("/api/register", { handle: "alice_1", password: "another password" })).status, 409, "handles are case-insensitive");

  const me = await c.get("/api/me");
  assert.equal(me.data.account.handle, "Alice_1");
  assert.equal(me.data.state.status, "idle");
  assert.deepEqual((await client(base).get("/api/me")).data, { account: null });

  assert.equal((await c.post("/api/logout")).status, 204);
  assert.deepEqual((await c.get("/api/me")).data, { account: null });

  const wrong = await c.post("/api/login", { handle: "Alice_1", password: "not the password" });
  const unknown = await c.post("/api/login", { handle: "nobody_here", password: "not the password" });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(wrong.data.error, unknown.data.error, "login doesn't reveal which handles exist");
  const login = await c.post("/api/login", { handle: "alice_1", password: "correct horse battery" });
  assert.equal(login.status, 200);
  assert.equal(login.data.account.apiToken, res.data.account.apiToken);

  const rotated = await c.post("/api/token/rotate", {});
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.data.apiToken, res.data.account.apiToken);
  const withOld = await fetch(`${base}/api/strategies`, { method: "POST", headers: { authorization: `Bearer ${res.data.account.apiToken}`, "content-type": "text/x-python" }, body: FORAGER });
  assert.equal(withOld.status, 401, "the old token stops working");
});

test("a request that didn't start on this site can't change anything", async () => {
  const { c } = await register(base, "csrf_victim");
  const forged = await c.post("/api/token/rotate", {}, { headers: { origin: "https://evil.example" } });
  assert.equal(forged.status, 403);
  const own = await c.post("/api/token/rotate", {}, { headers: { origin: base } });
  assert.equal(own.status, 200);
});

test("strategies: check, upload, versions, ownership and API tokens", async () => {
  const { c, account } = await register(base, "uploader");

  const checked = await retryLate(() => c.post("/api/strategies/validate", { source: FORAGER }), (res) => checkLate(res.data));
  assert.equal(checked.status, 200);
  assert.equal(checked.data.ok, true);
  assert.equal(checked.data.name, "Test Forager");
  assert.equal(checked.data.run.ok, true);
  assert.ok(checked.data.run.prints.length > 0);

  const bad = await c.post("/api/strategies/validate", { source: "import os\n" + FORAGER });
  assert.equal(bad.data.ok, false);
  assert.match(bad.data.errors[0].message, /import 'os' is not allowed/);
  assert.equal(bad.data.errors[0].line, 1);
  const crasher = await c.post("/api/strategies/validate", { source: CRASHER });
  assert.equal(crasher.data.ok, false);
  assert.match(crasher.data.run.error, /ZeroDivisionError/);

  const first = await c.post("/api/strategies", { source: FORAGER });
  assert.equal(first.status, 201);
  assert.deepEqual(Object.keys(first.data.strategy).sort(), ["createdAt", "id", "name", "sizeBytes", "version"]);
  assert.equal(first.data.strategy.version, 1);
  const again = await c.post("/api/strategies", { source: FORAGER });
  assert.equal(again.status, 200);
  assert.equal(again.data.strategy.id, first.data.strategy.id, "uploading identical source again changes nothing");
  const second = await c.post("/api/strategies", { source: `${FORAGER}\n# tweaked\n` });
  assert.equal(second.data.strategy.version, 2);
  assert.notEqual(second.data.strategy.id, first.data.strategy.id);

  const rejected = await c.post("/api/strategies", { source: "import os\n" + FORAGER });
  assert.equal(rejected.status, 422);
  assert.ok(Array.isArray(rejected.data.errors) && rejected.data.errors.length > 0);
  const huge = await c.post("/api/strategies", { source: `# ${"x".repeat(21_000)}\n${FORAGER}` });
  assert.equal(huge.status, 422);
  assert.equal((await c.post("/api/strategies", { source: 42 })).status, 400);

  const list = await c.get("/api/strategies");
  assert.deepEqual(list.data.strategies.map((s) => s.version), [2, 1]);
  assert.equal(list.data.strategies[0].lives, 0);
  const one = await c.get(`/api/strategies/${first.data.strategy.id}`);
  assert.equal(one.data.strategy.source, FORAGER);

  const { c: other } = await register(base, "snooper");
  assert.equal((await other.get(`/api/strategies/${first.data.strategy.id}`)).status, 404);
  assert.equal((await client(base).post("/api/strategies", { source: FORAGER })).status, 401);

  const viaToken = await fetch(`${base}/api/strategies`, {
    method: "POST",
    headers: { authorization: `Bearer ${account.apiToken}`, "content-type": "text/x-python" },
    body: `${FORAGER}\n# via the API\n`,
  });
  assert.equal(viaToken.status, 201);
  assert.equal((await viaToken.json()).strategy.version, 3);
  const tokenElsewhere = await fetch(`${base}/api/strategies`, { headers: { authorization: `Bearer ${account.apiToken}` } });
  assert.equal(tokenElsewhere.status, 401, "a token only uploads");
});

test("spawning: anyone can watch the field, and the strategy really runs", { timeout: 60_000 }, async () => {
  const { c } = await register(base, "player1");
  const strategy = await upload(c, FORAGER);

  assert.equal((await client(base).post("/api/spawn", { strategyId: strategy.id })).status, 401);
  assert.equal((await c.post("/api/spawn", { strategyId: 999_999 })).status, 404);
  assert.equal((await c.post("/api/spawn", {})).status, 422);
  const { c: thief } = await register(base, "thief");
  assert.equal((await thief.post("/api/spawn", { strategyId: strategy.id })).status, 404, "not someone else's strategy");

  const visitor = openSocket(base);
  await visitor.opened;
  const hello = await visitor.waitFor((m) => m.type === "hello");
  assert.equal(hello.world.width, 3000);
  const firstView = await visitor.waitFor((m) => m.type === "snapshot", 8000);
  assert.equal(firstView.full, true, "a visitor with no account and no blob is shown the whole field at once");
  assert.ok(firstView.pAdd.length > 1000, "pellets included");
  assert.equal(visitor.of("state").length, 0, "there is no blob state to send to someone who isn't logged in");

  const spawned = await c.post("/api/spawn", { strategyId: strategy.id });
  assert.equal(spawned.status, 202);
  const { state } = spawned.data;
  assert.equal(state.status, "alive");
  assert.equal(state.strategyId, strategy.id);
  assert.ok(state.lifeId > 0 && state.playerId > 0);
  assert.equal((await c.post("/api/spawn", { strategyId: strategy.id })).status, 409);
  assert.equal((await c.get("/api/me")).data.state.status, "alive");

  const mine = openSocket(base, { cookie: c.cookie });
  await mine.opened;
  assert.equal((await mine.waitFor((m) => m.type === "state")).state.status, "alive");
  const roster = await mine.waitFor((m) => m.type === "roster" && m.full);
  assert.deepEqual(roster.players.find((p) => p.id === state.playerId), { id: state.playerId, name: "Test Forager", owner: "player1", bot: false });
  const first = await mine.waitFor((m) => m.type === "snapshot");
  assert.equal(first.full, true, "the first snapshot is complete");
  assert.ok(first.pAdd.length > 1000, "it carries the pellet field");
  const snap = await mine.waitFor((m) => m.type === "snapshot" && m.cells.some((cell) => cell[1] === state.playerId));
  const cell = snap.cells.find((x) => x[1] === state.playerId);
  assert.equal(cell.length, 5);
  assert.ok(cell[4] > 90 && cell[4] < 110);
  const later = await mine.waitFor((m) => m.type === "snapshot" && !m.full && m.tick > snap.tick + 4);
  assert.ok(Array.isArray(later.pDel) && Array.isArray(later.moving));

  const seenByVisitor = await visitor.waitFor((m) => m.type === "snapshot" && m.cells.some((cell) => cell[1] === state.playerId));
  assert.equal(seenByVisitor.cells.find((x) => x[1] === state.playerId).length, 5, "the visitor watches the new blob appear");
  assert.ok(visitor.of("roster").some((m) => m.players.some((p) => p.id === state.playerId && p.name === "Test Forager")), "and is told whose it is");
  assert.ok(visitor.of("leaderboard").length >= 1, "and sees the leaderboard");

  const board = await until(async () => (await client(base).get("/api/leaderboard/live")).data.rows.find((r) => r.playerId === state.playerId), { message: "the blob on the live board" });
  assert.equal(board.owner, "player1");
  assert.equal(board.bot, false);
  assert.equal(board.name, "Test Forager");
  assert.equal(board.rank, 1);

  // wait for a few calls so the post-mortem has something to show
  await sleep(1200);
  srv.host.worker.postMessage({ type: "kill", playerId: state.playerId, cause: "removed" });
  await until(async () => (await c.get("/api/me")).data.state.status === "idle", { message: "the blob to be removed" });
  assert.ok((await visitor.waitFor((m) => m.type === "roster" && m.removed.includes(state.playerId))), "everyone watching is told the blob is gone");
  assert.ok((await mine.waitFor((m) => m.type === "state" && m.state.status === "idle")), "and its owner that they are idle again");
  assert.equal(mine.ws.readyState, mine.ws.OPEN, "the owner can go on watching the field");

  const after = (await c.get("/api/me")).data.state;
  assert.equal(after.lastLifeId, state.lifeId);
  assert.ok(after.cooldownMs > 0 && after.cooldownMs <= 600);
  const tooSoon = await c.post("/api/spawn", { strategyId: strategy.id });
  assert.equal(tooSoon.status, 429);
  assert.ok(tooSoon.data.retryMs > 0);

  const life = (await c.get(`/api/lives/${state.lifeId}`)).data.life;
  assert.equal(life.cause, "removed");
  assert.equal(life.strategy.name, "Test Forager");
  assert.equal(life.strategy.version, 1);
  assert.ok(life.diedAt >= life.spawnedAt);
  assert.ok(life.mem.calls >= 3, `mem: ${JSON.stringify(life.mem)}`);
  assert.ok(life.prints.some((l) => /call 1$/.test(l)), JSON.stringify(life.prints));
  assert.ok(life.trace.length >= 3 && life.trace[0].length === 4);
  assert.ok(life.peakMass >= 99 && life.finalMass > 0);
  assert.equal(life.killer, null);
  assert.equal(typeof life.configVersion, "number");
  assert.equal((await thief.get(`/api/lives/${state.lifeId}`)).status, 404, "post-mortems are private");
  assert.equal((await c.get("/api/lives")).data.lives[0].id, state.lifeId);

  await sleep(700);
  const again = await c.post("/api/spawn", { strategyId: strategy.id });
  assert.equal(again.status, 202, "after the cooldown a new life starts");
  assert.notEqual(again.data.state.lifeId, state.lifeId);
  srv.host.worker.postMessage({ type: "kill", playerId: again.data.state.playerId });
  visitor.close();
  mine.close();
});

test("a strategy that keeps failing is removed, and the post-mortem says why", { timeout: 60_000 }, async () => {
  const { c } = await register(base, "crashy");
  const strategy = await upload(c, CRASHER);
  const { data } = await c.post("/api/spawn", { strategyId: strategy.id });
  const lifeId = data.state.lifeId;
  await until(async () => (await c.get("/api/me")).data.state.status === "idle", { timeout: 20_000, message: "the failing blob to be removed" });
  const life = (await c.get(`/api/lives/${lifeId}`)).data.life;
  assert.equal(life.cause, "fault");
  assert.ok(life.prints.some((l) => /\[error\] ZeroDivisionError.*line 5/.test(l)), JSON.stringify(life.prints));
  assert.ok(life.prints.some((l) => /about to fail at/.test(l)), "what the strategy printed before it failed is kept: " + JSON.stringify(life.prints));
  assert.ok(life.prints.some((l) => /\[removed\]/.test(l)));
  assert.ok(life.ageSeconds >= 3.5, `lived ${life.ageSeconds} s (20 failed calls at 5 per second)`);
});

test("the history board ranks strategy versions, in every window and sort order", async () => {
  const c = client(base);
  const all = (await c.get("/api/leaderboard/history?window=all&sort=peak")).data.rows;
  const mine = all.find((r) => r.name === "Test Forager" && r.owner === "player1");
  assert.ok(mine, JSON.stringify(all));
  assert.equal(mine.version, 1);
  assert.ok(mine.lives >= 2 && mine.peakMass >= 99 && mine.longestLife > 1);
  assert.deepEqual(all.map((r) => r.rank), all.map((_, i) => i + 1));
  for (const q of ["window=24h&sort=life", "window=24h&sort=kills", "window=nonsense&sort=nonsense"]) {
    const res = await c.get(`/api/leaderboard/history?${q}`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.rows));
  }
  const day = (await c.get("/api/leaderboard/history?window=24h&sort=peak")).data.rows;
  assert.ok(day.some((r) => r.owner === "player1"));
});

test("logging in again is cheap to abuse only a few times per handle", async () => {
  await register(base, "hammered");
  const c = client(base);
  let last;
  for (let i = 0; i < 12; i++) last = await c.post("/api/login", { handle: "hammered", password: "wrong wrong wrong" });
  assert.equal(last.status, 429);
  assert.ok(last.data.retryMs > 0);
  assert.ok(Number(last.headers.get("retry-after")) > 0);
});

test("the socket refuses pages from other sites", async () => {
  const evil = openSocket(base, { origin: "https://evil.example" });
  await assert.rejects(evil.opened, /refused: 403/);
  const ok = openSocket(base, { origin: base });
  await ok.opened;
  ok.close();
});

test("docs and examples come with their numbers filled in", async () => {
  const c = client(base);
  const docs = (await c.get("/api/docs")).data;
  assert.ok(Array.isArray(docs.pages));
  for (const page of docs.pages) {
    assert.ok(["rules", "strategy-api", "concepts"].includes(page.slug));
    assert.ok(page.title.length > 0);
    assert.equal(/\{\{/.test(page.markdown), false, `${page.slug} has an unresolved token`);
  }
  const examples = (await c.get("/api/examples")).data;
  assert.ok(Array.isArray(examples.examples));
  for (const e of examples.examples) {
    assert.ok(e.slug && e.title && e.summary && e.level && e.tryThis && e.source.includes("def tick"));
    assert.ok(Array.isArray(e.concepts) && e.concepts.length > 0);
  }
});

test("a player can terminate their own blob: the life is recorded, and the usual respawn wait applies", { timeout: 60_000 }, async () => {
  const { c } = await register(base, "quitter");
  const strategy = await upload(c, FORAGER);

  assert.equal((await c.post("/api/terminate", {})).status, 409, "nothing to terminate yet");
  assert.equal((await client(base).post("/api/terminate", {})).status, 401, "only logged-in players can use it");

  const spawned = (await c.post("/api/spawn", { strategyId: strategy.id })).data.state;
  assert.equal(spawned.status, "alive");

  const forged = await c.post("/api/terminate", {}, { headers: { origin: "http://evil.example" } });
  assert.equal(forged.status, 403, "another website can't end your blob");
  assert.equal((await c.get("/api/me")).data.state.status, "alive");

  await sleep(1200); // a few calls, so the post-mortem has something to show
  const ended = await c.post("/api/terminate", {});
  assert.equal(ended.status, 200, ended.text);
  assert.equal(ended.data.state.status, "idle", "the answer is the final state, not 'about to end'");
  assert.equal(ended.data.state.lastLifeId, spawned.lifeId);
  assert.ok(ended.data.state.cooldownMs > 0, "ending a life by choice costs the same wait as losing it");

  const life = (await c.get(`/api/lives/${spawned.lifeId}`)).data.life;
  assert.equal(life.cause, "terminated");
  assert.equal(life.killer, null);
  assert.ok(life.diedAt >= life.spawnedAt);
  assert.ok(life.peakMass >= 100);
  assert.ok(life.prints.some((l) => /call \d+/.test(l)) && life.mem !== null, "the post-mortem has the strategy's memory and output");
  assert.equal((await c.get("/api/lives")).data.lives[0].cause, "terminated");
  assert.equal((await c.post("/api/terminate", {})).status, 409, "it is already gone");

  await until(async () => !(await client(base).get("/api/leaderboard/live")).data.rows.some((r) => r.owner === "quitter"), { message: "the blob to leave the live board" });
  await until(async () => (await c.post("/api/spawn", { strategyId: strategy.id })).status === 202, { every: 200, message: "the respawn wait to pass" });
  assert.equal((await c.get("/api/me")).data.state.status, "alive", "the same account can play again");
});
