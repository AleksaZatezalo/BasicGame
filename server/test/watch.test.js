import test from "node:test";
import assert from "node:assert/strict";
import { openSocket, sleep, startTestServer, until } from "./helpers.js";

/** What a client holds after the snapshots it has received up to `tick`: the pellets, and the newest cells. */
function replay(socket, tick = Infinity) {
  const pellets = new Map();
  let cells = [];
  let at = null;
  for (const m of socket.of("snapshot")) {
    if (m.tick > tick) break;
    if (m.full) pellets.clear();
    for (const p of m.pAdd) pellets.set(p[0], p);
    for (const id of m.pDel) pellets.delete(id);
    cells = m.cells;
    at = m.tick;
  }
  return { pellets, cells, tick: at };
}
const ids = (pellets) => [...pellets.keys()].sort((a, b) => a - b);

test("someone who connects late is brought up to date on their own, and stays in step with the stream", { timeout: 90_000 }, async () => {
  // bots eat and the food regrows, so the stream of changes has something in it
  const srv = await startTestServer({ env: { houseBots: 3, botMix: [{ slug: "forager", count: 3 }] } });
  try {
    await until(() => srv.host.status().bots === 3, { timeout: 40_000, message: "the house bots to spawn" });

    const early = openSocket(srv.url);
    await early.opened;
    await early.waitFor((m) => m.type === "snapshot" && !m.full && m.pDel.length + m.pAdd.length > 0, 20_000);
    await sleep(1500);
    const fullsBefore = early.of("snapshot").filter((m) => m.full).length;
    assert.equal(fullsBefore, 1, "the early client got its catch-up and then only changes");

    const late = openSocket(srv.url);
    await late.opened;
    const catchUp = await late.waitFor((m) => m.type === "snapshot");
    assert.equal(catchUp.full, true);
    assert.deepEqual(catchUp.pDel, []);
    assert.equal(late.messages.findIndex((m) => m.type === "snapshot") > late.messages.findIndex((m) => m.type === "roster"), true, "the names arrive before the cells that use them");
    assert.equal(late.of("roster")[0].full, true);
    assert.equal(late.of("roster")[0].players.length, 3);

    // the picture it was given is the one the early client had built up to the same tick
    await early.waitFor((m) => m.type === "snapshot" && m.tick >= catchUp.tick);
    const expected = replay(early, catchUp.tick);
    assert.equal(expected.tick, catchUp.tick);
    assert.deepEqual(ids(replay(late).pellets), ids(expected.pellets), "the same pellets");
    assert.deepEqual(catchUp.cells, expected.cells, "and the same cells");
    assert.ok(catchUp.cells.length >= 3);

    // joining did not make the server resend the field to the one who was already watching
    await sleep(2000);
    assert.equal(early.of("snapshot").filter((m) => m.full).length, fullsBefore, "nobody else got a full snapshot because someone connected");

    // and from then on both reconstruct the same field from the changes
    await late.waitFor((m) => m.type === "snapshot" && m.tick > catchUp.tick + 20);
    const upTo = Math.min(late.last("snapshot").tick, early.last("snapshot").tick);
    const a = replay(early, upTo);
    const b = replay(late, upTo);
    assert.equal(a.tick, b.tick);
    assert.deepEqual(ids(b.pellets), ids(a.pellets), "still the same pellets after a while");
    assert.deepEqual(b.cells, a.cells);
    early.close();
    late.close();
  } finally {
    await srv.close();
  }
});

test("a crowd of new connections costs the watchers who are already there nothing", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const watcher = openSocket(srv.url);
    await watcher.opened;
    await watcher.waitFor((m) => m.type === "snapshot" && !m.full, 15_000);
    const before = watcher.of("snapshot").filter((m) => m.full).length;

    const crowd = Array.from({ length: 12 }, () => openSocket(srv.url));
    await Promise.all(crowd.map((s) => s.opened));
    await Promise.all(crowd.map((s) => s.waitFor((m) => m.type === "snapshot")));
    for (const s of crowd) assert.equal(s.of("snapshot")[0].full, true, "each one starts from a full picture");
    await sleep(1200);
    assert.equal(watcher.of("snapshot").filter((m) => m.full).length, before, "twelve newcomers, and not one full snapshot sent to the watcher");
    for (const s of [watcher, ...crowd]) s.close();
  } finally {
    await srv.close();
  }
});
