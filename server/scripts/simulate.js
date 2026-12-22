#!/usr/bin/env node
// Headless arena for tuning strategies and game balance. It runs strategies against each other
// without a server or a database, in lockstep (every decision finishes before the world moves on),
// so a run is deterministic and much faster than real time. Then it prints how each one did.
//
//   node server/scripts/simulate.js                          every example, 2 copies each, 300 s
//   node server/scripts/simulate.js --only hunter,forager --copies 4 --seconds 600
//   node server/scripts/simulate.js --file my_strategy.py --copies 3
//
// Options: --seconds N  --copies N  --seed N  --procs N  --only slug,slug  --file path.py (repeatable)
//          --dir examples-folder  --json out.json  --quiet
// Strategies from --file are added to the examples (use --only none to run only your own).
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CONFIG } from "@arena/shared";
import { ROOT } from "../src/config.js";
import { loadExamples } from "../src/docs.js";
import { SandboxPool, defaultPoolSize, strategyKey } from "../src/sandbox/pool.js";
import { runLockstep } from "../src/sim/lockstep.js";

const { values: opt } = parseArgs({
  options: {
    seconds: { type: "string", default: "300" },
    copies: { type: "string", default: "2" },
    only: { type: "string" },
    file: { type: "string", multiple: true },
    seed: { type: "string", default: "1" },
    procs: { type: "string", default: String(defaultPoolSize()) },
    dir: { type: "string", default: path.join(ROOT, "examples") },
    json: { type: "string" },
    quiet: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (opt.help) {
  const header = fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//"));
  console.log(header.map((l) => l.slice(3)).join("\n"));
  process.exit(0);
}

const say = (...a) => opt.quiet || console.error(...a);

const strategies = [];
{
  const only = opt.only ? new Set(opt.only.split(",").map((s) => s.trim())) : null;
  for (const e of loadExamples(opt.dir).examples) {
    if (!only || only.has(e.slug)) strategies.push({ slug: e.slug, name: e.name, source: e.source });
  }
  for (const file of opt.file ?? []) {
    const source = fs.readFileSync(file, "utf8");
    const slug = path.basename(file, ".py");
    strategies.push({ slug, name: /^NAME\s*=\s*["']([^"']+)["']/m.exec(source)?.[1] ?? slug, source });
  }
}
if (strategies.length === 0) {
  console.error("no strategies to run");
  process.exit(1);
}
for (const s of strategies) s.key = strategyKey(s.source);

const seconds = Number(opt.seconds);
const copies = Number(opt.copies);
const pool = new SandboxPool({ size: Number(opt.procs), config: CONFIG, log: (level, msg) => say(`[${level}] ${msg}`) });
say(`${strategies.length * copies} blobs, ${strategies.length} strategies, ${seconds} simulated seconds, ${opt.procs} sandbox processes (starting, ~3 s)`);
await pool.start();

const result = await runLockstep({
  strategies,
  copies,
  seconds,
  seed: Number(opt.seed),
  config: CONFIG,
  pool,
  onProgress(world, wall) {
    const top = world
      .leaderboard()
      .slice(0, 3)
      .map((r) => `${r.name} ${Math.round(r.mass)}`)
      .join(", ");
    say(`  t=${Math.round(world.tick / CONFIG.tickRate)} s  alive ${world.players.size}  top: ${top}  (${wall.toFixed(0)} s elapsed)`);
  },
});
const poolStats = pool.stats();
pool.close();

const fix = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "-");
const pad = (s, n) => String(s).padEnd(n);
const rpad = (s, n) => String(s).padStart(n);
const { rows } = result;

console.log(`\n${result.blobs} blobs for ${seconds} s (seed ${opt.seed}); ${result.wallSeconds.toFixed(1)} s of wall time, ${fix(seconds / result.wallSeconds, 1)}x real time\n`);
console.log(
  [pad("strategy", 16), rpad("died", 5), rpad("alive", 6), rpad("avg life", 9), rpad("longest", 8), rpad("avg peak", 9), rpad("best peak", 10), rpad("kills", 6), rpad("eaten", 6), rpad("mean mass", 10), rpad("ms/call", 8), rpad("worst", 7), rpad("faults", 7)].join(" "),
);
for (const r of [...rows].sort((a, b) => b.meanMass - a.meanMass)) {
  console.log(
    [pad(r.slug, 16), rpad(r.died, 5), rpad(r.alive, 6), rpad(fix(r.avgLife), 9), rpad(fix(r.longest), 8), rpad(fix(r.avgPeak), 9), rpad(fix(r.bestPeak), 10), rpad(r.kills, 6), rpad(r.eaten, 6), rpad(fix(r.meanMass), 10), rpad(fix(r.msPerCall, 2), 8), rpad(fix(r.worstMs, 1), 7), rpad(r.failed, 7)].join(" "),
  );
}

const slugs = rows.map((r) => r.slug);
if (slugs.length <= 14) {
  console.log("\nwho eats whom (row was eaten by column):");
  console.log(pad("", 16) + slugs.map((s) => rpad(s.slice(0, 9), 10)).join(""));
  for (const r of rows) console.log(pad(r.slug, 16) + slugs.map((s) => rpad(r.eatenBy[s] ?? 0, 10)).join(""));
}
const { ledger } = result;
const matrix = (title, table) => {
  const givers = slugs.filter((g) => table[g] && Object.keys(table[g]).length > 0);
  if (givers.length === 0) return;
  console.log(`\n${title}:`);
  console.log(pad("", 16) + slugs.map((s) => rpad(s.slice(0, 9), 10)).join(""));
  for (const g of givers) console.log(pad(g, 16) + slugs.map((s) => rpad(Math.round(table[g][s] ?? 0), 10)).join(""));
};
if (slugs.length <= 14) {
  matrix("gift mass delivered (row ejected, column absorbed; each gift to a different player counts its full benefit)", ledger.gifts);
  matrix("cells eaten (row ate, column was eaten; includes non-final cells)", ledger.eats);
}
console.log(`\nejects: ${JSON.stringify(ledger.ejects)}\nsplits: ${JSON.stringify(ledger.splits)}`);
for (const r of rows) for (const e of r.errors) console.log(`\n${r.slug} had a failed call: ${e}`);
for (const r of rows.filter((x) => Object.keys(x.causes).some((c) => c !== "eaten"))) {
  console.log(`\n${r.slug}: deaths by cause ${JSON.stringify(r.causes)}${r.prints.length ? `\n  ${r.prints.join("\n  ")}` : ""}`);
}
console.log(`\nsandbox: ${JSON.stringify(poolStats)}`);

if (opt.json) fs.writeFileSync(opt.json, JSON.stringify({ seconds, seed: opt.seed, rows }, null, 2));
process.exit(0);
