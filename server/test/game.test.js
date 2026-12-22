import test from "node:test";
import assert from "node:assert/strict";
import { FORAGER, openSocket, register, startTestServer, sleep, until } from "./helpers.js";

const CHASER = `import math

NAME = "Chaser"

def tick(view, mem, rng):
    if view.blobs:
        b = view.blobs[0]
        return {"move": math.atan2(b.y - view.me.y, b.x - view.me.x)}
    return {"move": rng.random() * 6.28}
`;

async function player(srv, handle, source = FORAGER) {
  const { c, account } = await register(srv.url, handle);
  const res = await c.post("/api/strategies", { source });
  assert.equal(res.status, 201, res.text);
  return { c, account, strategy: res.data.strategy };
}

const stateOf = async (p) => (await p.c.get("/api/me")).data.state;

test("a full arena queues newcomers in order and admits them as blobs die", { timeout: 90_000 }, async () => {
  const srv = await startTestServer({ config: { capacity: 2, spawn: { respawnSeconds: 0.2 } } });
  try {
    const players = [];
    for (const handle of ["queue_a", "queue_b", "queue_c", "queue_d"]) players.push(await player(srv, handle));
    const [pa, pb, pc, pd] = players;

    assert.equal((await pa.c.post("/api/spawn", { strategyId: pa.strategy.id })).data.state.status, "alive");
    assert.equal((await pb.c.post("/api/spawn", { strategyId: pb.strategy.id })).data.state.status, "alive");
    const queuedC = await pc.c.post("/api/spawn", { strategyId: pc.strategy.id });
    assert.equal(queuedC.status, 202);
    assert.equal(queuedC.data.state.status, "queued");
    assert.equal(queuedC.data.state.queuePosition, 1);
    const queuedD = await pd.c.post("/api/spawn", { strategyId: pd.strategy.id });
    assert.equal(queuedD.data.state.queuePosition, 2);
    assert.equal((await pc.c.post("/api/spawn", { strategyId: pc.strategy.id })).status, 409, "already queued");
    assert.equal(srv.host.status().queued, 2);

    const socket = openSocket(srv.url, { cookie: pc.c.cookie });
    await socket.opened;
    assert.equal((await socket.waitFor((m) => m.type === "state")).state.status, "queued");
    await socket.waitFor((m) => m.type === "snapshot"); // a player who is only queued watches the field too

    const visitor = openSocket(srv.url);
    await visitor.opened;
    await visitor.waitFor((m) => m.type === "snapshot", 8000);

    srv.host.worker.postMessage({ type: "kill", playerId: (await stateOf(pa)).playerId });
    await until(async () => (await stateOf(pc)).status === "alive", { message: "the first in line to be admitted" });
    assert.equal((await socket.waitFor((m) => m.type === "state" && m.state.status === "alive")).state.status, "alive");
    assert.equal((await stateOf(pd)).status, "queued");
    assert.equal((await stateOf(pd)).queuePosition, 1, "the line moves up");
    assert.equal(srv.host.status().live, 2);

    srv.host.worker.postMessage({ type: "kill", playerId: (await stateOf(pb)).playerId });
    await until(async () => (await stateOf(pd)).status === "alive", { message: "the second in line" });
    socket.close();
    visitor.close();
  } finally {
    await srv.close();
  }
});

test("when a blob is eaten, the post-mortem names who ate it", { timeout: 90_000 }, async () => {
  const srv = await startTestServer({
    config: {
      world: { width: 600, height: 600 },
      spawn: { protectionSeconds: 0.2, respawnSeconds: 0.3 },
      eat: { massRatio: 1 }, // equal blobs can eat each other, so the duel always ends
    },
  });
  try {
    const x = await player(srv, "duel_x", CHASER);
    const y = await player(srv, "duel_y", CHASER);
    const sx = (await x.c.post("/api/spawn", { strategyId: x.strategy.id })).data.state;
    const sy = (await y.c.post("/api/spawn", { strategyId: y.strategy.id })).data.state;

    await until(async () => (await stateOf(x)).status === "idle" || (await stateOf(y)).status === "idle", {
      timeout: 40_000,
      message: "one chaser to eat the other",
    });
    const [loser, winner, loserState] = (await stateOf(x)).status === "idle" ? [x, y, sx] : [y, x, sy];
    const life = (await loser.c.get(`/api/lives/${loserState.lifeId}`)).data.life;
    assert.equal(life.cause, "eaten");
    assert.deepEqual(life.killer, {
      name: "Chaser",
      owner: winner.account.handle,
      bot: false,
      strategyId: winner.strategy.id,
      version: 1,
    });
    assert.ok(life.finalMass >= 99);
    assert.ok(life.trace.length >= 1);

    // the board refreshes once a second
    const row = await until(
      async () => (await winner.c.get("/api/leaderboard/live")).data.rows.find((r) => r.owner === winner.account.handle && r.kills === 1),
      { message: "the winner's kill on the live board" },
    );
    assert.ok(row.mass > 150, `the winner took the loser's mass: ${row.mass}`);

    // the dashboard credits the kill to the winner's strategy and the death to the loser's
    const dashboard = srv.host.dashboard(300_000);
    const rowOf = (who) => dashboard.rows.find((r) => r.kind === "player" && r.owner === who.account.handle);
    assert.equal(rowOf(winner).kills, 1);
    assert.equal(rowOf(winner).deaths, 0);
    assert.equal(rowOf(loser).deaths, 1);
    assert.equal(rowOf(loser).kills, 0);
    assert.deepEqual(rowOf(loser).eatenBy, { name: "Chaser", count: 1 });

    await sleep(500);
    srv.host.worker.postMessage({ type: "kill", playerId: (await stateOf(winner)).playerId });
    await until(async () => (await stateOf(winner)).status === "idle");
    const history = (await winner.c.get("/api/leaderboard/history?sort=kills")).data.rows;
    assert.equal(history[0].owner, winner.account.handle, "the winner tops the kills board");
    assert.equal(history[0].kills, 1);
  } finally {
    await srv.close();
  }
});

test("a server restart ends every life that was open", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  const p = await player(srv, "survivor");
  const spawned = (await p.c.post("/api/spawn", { strategyId: p.strategy.id })).data.state;
  assert.equal(spawned.status, "alive");
  await srv.host.stop();
  const life = srv.store.lifeById(spawned.lifeId);
  assert.equal(life.cause, "restart");
  assert.ok(life.died_at >= life.spawned_at);
  await srv.close();
});

test("two spawn requests at once place one blob", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const p = await player(srv, "double_click");
    const body = { strategyId: p.strategy.id };
    const [a, b] = await Promise.all([p.c.post("/api/spawn", body), p.c.post("/api/spawn", body)]);
    assert.deepEqual([a.status, b.status].sort(), [202, 409]);
    assert.equal(srv.host.status().live, 1, "one blob in the world");
    assert.equal((await p.c.get("/api/lives")).data.lives.length, 1, "one life on record");
  } finally {
    await srv.close();
  }
});

test("if the simulation worker dies, open lives end and a new worker takes over", { timeout: 90_000 }, async () => {
  const logs = [];
  const srv = await startTestServer({ logs, config: { spawn: { respawnSeconds: 0.2 } } });
  try {
    const p = await player(srv, "unlucky");
    const first = (await p.c.post("/api/spawn", { strategyId: p.strategy.id })).data.state;
    assert.equal(first.status, "alive");
    const oldWorker = srv.host.worker;

    await oldWorker.terminate();
    await until(async () => (await stateOf(p)).status === "idle", { message: "the blob to be ended" });
    const life = srv.store.lifeById(first.lifeId);
    assert.equal(life.cause, "restart");
    assert.ok(life.died_at >= life.spawned_at);
    assert.ok(logs.some((l) => /simulation worker stopped/.test(l)), logs.join("\n"));

    const early = await p.c.post("/api/spawn", { strategyId: p.strategy.id });
    assert.ok([503, 202].includes(early.status), "while the new worker boots, spawning is refused politely, not crashed");

    await until(() => srv.host.ready && srv.host.worker !== oldWorker, { timeout: 40_000, message: "the new worker" });
    await until(async () => {
      const res = await p.c.post("/api/spawn", { strategyId: p.strategy.id });
      return res.status === 202 || (res.status === 409 && (await stateOf(p)).status === "alive");
    }, { timeout: 20_000, every: 500, message: "a new life" });
    assert.equal((await stateOf(p)).status, "alive");
    assert.notEqual((await stateOf(p)).lifeId, first.lifeId);
  } finally {
    await srv.close();
  }
});

test("leaving the queue frees the place, and everyone behind moves up", { timeout: 90_000 }, async () => {
  const srv = await startTestServer({ config: { capacity: 1, spawn: { respawnSeconds: 0.2 } } });
  try {
    const [pa, pb, pc] = [await player(srv, "lq_a"), await player(srv, "lq_b"), await player(srv, "lq_c")];
    assert.equal((await pa.c.post("/api/spawn", { strategyId: pa.strategy.id })).data.state.status, "alive");
    assert.equal((await pb.c.post("/api/spawn", { strategyId: pb.strategy.id })).data.state.queuePosition, 1);
    assert.equal((await pc.c.post("/api/spawn", { strategyId: pc.strategy.id })).data.state.queuePosition, 2);

    const socket = openSocket(srv.url, { cookie: pc.c.cookie });
    await socket.opened;
    await socket.waitFor((m) => m.type === "state" && m.state.queuePosition === 2);

    const left = await pb.c.post("/api/terminate", {});
    assert.equal(left.status, 200, left.text);
    assert.equal(left.data.state.status, "idle");
    assert.equal(left.data.state.queuePosition, null);
    assert.equal(left.data.state.lastLifeId, null, "someone who never played has no life to read");
    await socket.waitFor((m) => m.type === "state" && m.state.queuePosition === 1); // pushed, no refresh needed
    assert.equal(srv.host.status().queued, 1);
    assert.equal((await pb.c.post("/api/terminate", {})).status, 409, "no longer in the queue");

    // the place goes to the next in line, not to the one who left
    assert.equal((await pa.c.post("/api/terminate", {})).data.state.status, "idle");
    await until(async () => (await stateOf(pc)).status === "alive", { message: "the next in line to be admitted" });
    assert.equal((await stateOf(pb)).status, "idle");
    assert.equal(srv.host.status().live, 1);
    socket.close();
  } finally {
    await srv.close();
  }
});

test("terminate requests that overlap end the blob once", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ config: { spawn: { respawnSeconds: 0.2 } } });
  try {
    const p = await player(srv, "double_tap");
    const first = (await p.c.post("/api/spawn", { strategyId: p.strategy.id })).data.state;
    assert.equal(first.status, "alive");

    let kills = 0;
    const post = srv.host.worker.postMessage.bind(srv.host.worker);
    srv.host.worker.postMessage = (message, ...rest) => {
      if (message.type === "kill") kills++;
      return post(message, ...rest);
    };
    const states = await Promise.all([srv.host.requestTerminate(p.account), srv.host.requestTerminate(p.account), srv.host.requestTerminate(p.account)]);
    assert.deepEqual(states.map((s) => s.status), ["idle", "idle", "idle"]);
    assert.equal(kills, 1, "the worker is asked once, however many requests are waiting");

    const lives = (await p.c.get("/api/lives")).data.lives;
    assert.equal(lives.length, 1);
    assert.equal(lives[0].cause, "terminated");
    assert.equal(srv.host.terminating.size, 0, "nothing is left waiting");
  } finally {
    await srv.close();
  }
});

test("a blob that is still being placed can't be terminated yet", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const p = await player(srv, "too_early");
    srv.host.stateOf(p.account.id).placing = true; // what requestSpawn sets while the worker places the blob
    await assert.rejects(() => srv.host.requestTerminate(p.account), (e) => e.status === 409 && /being placed/.test(e.message));
    srv.host.stateOf(p.account.id).placing = false;
    await assert.rejects(() => srv.host.requestTerminate(p.account), (e) => e.status === 409 && /no blob/.test(e.message));
  } finally {
    await srv.close();
  }
});
