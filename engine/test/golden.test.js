import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "@arena/shared";
import { playScenario } from "./scenario.js";

// These digests were recorded from the engine as it was when the experiment controls (killerGain,
// meanPartnershipSeconds, spare) were added. With the controls at their defaults the game must be the
// same game: same ids, same views, same events, same masses at every tick. If a rule is changed on
// purpose, record new digests and say why in the commit.
const GOLDEN = [
  { seed: 42, players: 24, seconds: 60, digest: "bfec701adcde280aa06d56f8ae0791ee48d5be74" },
  { seed: 7, players: 40, seconds: 90, digest: "b3edd8563b3996b47916075801fdcf40d59d3845" },
];

for (const g of GOLDEN) {
  test(`the default rules play the recorded game (seed ${g.seed}, ${g.players} players, ${g.seconds} s)`, () => {
    const { digest, counts } = playScenario(g);
    assert.ok(counts.eject > 20 && counts.split > 10 && counts.absorbed > 20 && counts.eaten > 10, `the scenario should use every rule: ${JSON.stringify(counts)}`);
    assert.equal(digest, g.digest);
  });
}

test("the controls at their neutral values are the defaults", () => {
  assert.equal(CONFIG.killerGain, 1, "a killer gets the whole of its prey");
  assert.equal(CONFIG.meanPartnershipSeconds, Infinity, "partnerships never end by themselves");
});
