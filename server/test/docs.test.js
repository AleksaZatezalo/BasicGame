import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import { ROOT } from "../src/config.js";
import { derivedValues, loadDocs, loadExamples, parseExample, render, templateContext } from "../src/docs.js";

const context = templateContext(CONFIG, { origin: "http://localhost:3000", configVersion: 1 });

test("render fills in tokens from the config and reports the ones it doesn't know", () => {
  const { text, unresolved } = render("A {{world.width}} by {{ world.height }} arena at {{derived.decisionHz}} Hz; {{nope.x}} {{world}}", context);
  assert.equal(text, "A 3000 by 3000 arena at 5 Hz; {{nope.x}} {{world}}");
  assert.deepEqual(unresolved, ["nope.x", "world"], "unknown paths and whole sections are reported, not guessed");
});

test("numbers derived from the config are computed, not copied", () => {
  const d = derivedValues(CONFIG);
  assert.equal(d.decisionHz, CONFIG.tickRate / CONFIG.decisionEvery);
  assert.equal(d.patchCount, CONFIG.world.patches ** 2);
  assert.equal(d.maxSourceKB, CONFIG.strategy.maxSourceBytes / 1024);
  assert.equal(d.radiusAtSpawn, Math.round(CONFIG.cell.radiusFactor * Math.sqrt(CONFIG.spawn.mass) * 100) / 100);
  assert.ok(d.ejectLossPercent > 0 && d.ejectLossPercent < 100);
  assert.ok(d.pairUpkeepSavingPercent > 0 && d.pairUpkeepSavingPercent < 100, "two half-size cells pay less upkeep than one");
  assert.ok(d.ejectRange > 0);

  const slower = derivedValues({ ...CONFIG, tickRate: 40 });
  assert.equal(slower.decisionHz, 10, "changing the config changes what the docs say");
});

test("the gift payoffs the docs quote come from the config and form a prisoner's dilemma", () => {
  const d = derivedValues(CONFIG);
  assert.equal(d.giftTemptation, CONFIG.eject.giftBenefit);
  assert.equal(d.giftReward, CONFIG.eject.giftBenefit - CONFIG.eject.giftCost);
  assert.equal(d.giftSucker, -CONFIG.eject.giftCost);
  assert.equal(d.giftNetGain, d.giftReward);
  assert.equal(d.selfFeedLoss, CONFIG.eject.giftCost - CONFIG.eject.pelletMass);
  assert.ok(d.giftTemptation > d.giftReward && d.giftReward > 0 && 0 > d.giftSucker, "T > R > P > S with P = 0");
  assert.ok(2 * d.giftReward > d.giftTemptation + d.giftSucker, "2R > T + S");
  assert.ok(d.selfFeedLoss > 0, "feeding yourself never gains");
});

test("the documentation pages exist and every token in them resolves", () => {
  const { pages, unresolved } = loadDocs(path.join(ROOT, "docs"), context);
  assert.deepEqual(unresolved, [], "a {{token}} in the docs that the config can't fill in");
  assert.deepEqual(pages.map((p) => p.slug), ["rules", "strategy-api", "concepts"]);
  for (const page of pages) {
    assert.ok(page.title.length > 0, `${page.slug} needs a # title`);
    assert.ok(page.markdown.length > 1500, `${page.slug} looks too short to be a real page`);
    assert.equal(page.markdown.includes("{{"), false, `${page.slug} still contains an unfilled {{token}}`);
  }
});

test("example headers are parsed, and a bad header is explained", () => {
  const good = parseExample(
    "demo",
    `"""Demo title
summary: Does a thing.
concepts: one, two
level: beginner
try: Change X.
"""
NAME = "Demo"

def tick(view, mem, rng):
    return None
`,
  );
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.example, {
    slug: "demo",
    title: "Demo title",
    name: "Demo",
    summary: "Does a thing.",
    concepts: ["one", "two"],
    level: "beginner",
    tryThis: "Change X.",
    source: good.example.source,
  });

  const bad = parseExample("broken", `"""Broken\nlevel: expert\n"""\ndef tick(view, mem, rng):\n    return None\n`);
  assert.ok(bad.problems.some((p) => /summary/.test(p)));
  assert.ok(bad.problems.some((p) => /level must be one of/.test(p)));
  assert.ok(bad.problems.some((p) => /no NAME/.test(p)));
  assert.ok(parseExample("nodoc", "NAME = 'x'\n").problems[0].includes("docstring"));
});

test("every internal link in the docs points at a real page, heading or example", () => {
  const { pages } = loadDocs(path.join(ROOT, "docs"), context);
  const { examples } = loadExamples(path.join(ROOT, "examples"));
  // the same slugs the web app gives headings
  const slugify = (t) => t.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const headings = Object.fromEntries(pages.map((p) => [p.slug, new Set([...p.markdown.matchAll(/^#{1,4}\s+(.+)$/gm)].map((m) => slugify(m[1])))]));
  const exampleSlugs = new Set(examples.map((e) => e.slug));
  const broken = [];
  let checked = 0;
  for (const page of pages) {
    const prose = page.markdown.replace(/```[\s\S]*?```/g, "");
    for (const [, text, href] of prose.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(href)) continue;
      checked++;
      const [target, hash] = href.split("#");
      let slug = page.slug;
      if (target) {
        const m = /^\/docs\/(.+)$/.exec(target);
        if (!m) {
          broken.push(`${page.slug}: unexpected link ${href}`);
          continue;
        }
        if (m[1] === "examples") continue;
        const example = /^examples\/(.+)$/.exec(m[1]);
        if (example) {
          if (!exampleSlugs.has(example[1])) broken.push(`${page.slug}: no example "${example[1]}" (${text})`);
          continue;
        }
        slug = m[1];
        if (!headings[slug]) {
          broken.push(`${page.slug}: no docs page "${slug}"`);
          continue;
        }
      }
      if (hash && !headings[slug].has(hash)) broken.push(`${page.slug}: ${href} matches no heading`);
    }
  }
  assert.deepEqual(broken, []);
  assert.ok(checked >= 20, `expected the docs to be well linked, found only ${checked} internal links`);
});
