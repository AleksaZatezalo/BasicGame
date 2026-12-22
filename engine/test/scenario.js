import { createHash } from "node:crypto";
import { CONFIG } from "@arena/shared";
import { World } from "../src/index.js";
import { lcg } from "./helpers.js";

/**
 * A scripted game that touches every rule: foraging, gifts, eating, splitting and merging. The
 * players follow a fixed, simple policy that reads only its view, and every view and every
 * snapshot goes into one digest. Two engines that produce the same digest produced the same game,
 * down to every id and every event the strategies were shown.
 *
 * It does not depend on anything but the engine, so it can be run against any version of it.
 */
export function playScenario({ config = CONFIG, seed = 42, players = 24, seconds = 60, extra = () => {} } = {}) {
  const rand = lcg(seed * 7919 + 1);
  const w = new World(config, { seed });
  const digest = createHash("sha1");
  const counts = { eject: 0, split: 0, absorbed: 0, eaten: 0, views: 0 };
  w.onEvent = (ev) => {
    if (ev.type in counts) counts[ev.type]++;
  };

  for (let i = 0; i < players; i++) {
    w.addPlayer({ name: `p${i}`, x: 700 + rand() * 500, y: 700 + rand() * 500, mass: 60 + Math.floor(rand() * 340) });
  }

  const decide = (view) => {
    const me = view.me;
    const dist = (o) => Math.hypot(o.x - me.x, o.y - me.y);
    const threat = view.blobs.find((b) => b.mass >= 1.2 * me.mass && dist(b) < 300);
    if (threat) return { move: Math.atan2(me.y - threat.y, me.x - threat.x) };
    const prey = view.blobs.find((b) => me.mass >= 1.2 * b.mass && dist(b) < 250);
    const action = {};
    if (prey) {
      action.move = Math.atan2(prey.y - me.y, prey.x - me.x);
      if (rand() < 0.02) action.split = action.move;
    } else if (view.food.length > 0) {
      const best = view.food.reduce((a, f) => (f.mass / (dist(f) + 20) > a.mass / (dist(a) + 20) ? f : a));
      action.move = Math.atan2(best.y - me.y, best.x - me.x);
    } else {
      action.move = rand() * 2 * Math.PI;
    }
    const peer = view.blobs.find((b) => b.mass < 1.2 * me.mass && b.mass * 1.2 > me.mass && dist(b) < 200);
    if (peer && rand() < 0.15) {
      action.eject = Math.atan2(peer.y - me.y, peer.x - me.x);
      action.move = action.eject;
    }
    return action;
  };

  const ticks = seconds * config.tickRate;
  for (let t = 0; t < ticks; t++) {
    if (t % config.decisionEvery === 0) {
      for (const id of [...w.players.keys()]) {
        const view = w.buildView(id);
        digest.update(JSON.stringify(view));
        counts.views++;
        w.applyAction(id, decide(view));
      }
    }
    extra(w, t);
    w.step();
    digest.update(JSON.stringify(w.snapshot({ full: t % 100 === 0 })));
  }
  const records = w.drainLifecycle();
  for (const rec of records) digest.update(JSON.stringify({ type: rec.type, playerId: rec.playerId, tick: rec.tick, cause: rec.cause ?? null }));
  return { digest: digest.digest("hex"), counts, world: w, records };
}
