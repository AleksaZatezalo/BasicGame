import fs from "node:fs";
import path from "node:path";

const DOC_PAGES = ["rules", "strategy-api", "concepts"];
const EXAMPLE_ORDER = ["wanderer", "forager", "hunter", "patch_bandit", "tit_for_tat", "free_rider", "hunting_friendly_tit_for_tat", "bayes_trader", "kingmaker", "resident"];
const LEVELS = new Set(["beginner", "intermediate", "advanced"]);

const round = (v) => Math.round(v * 100) / 100;

/** Numbers the docs quote that are computed from the config rather than stored in it. */
export function derivedValues(config) {
  const radius = (mass) => config.cell.radiusFactor * Math.sqrt(mass);
  const { coefficient, exponent } = config.upkeep;
  const single = coefficient * 1000 ** exponent;
  const pair = 2 * coefficient * 500 ** exponent;
  return {
    decisionHz: config.tickRate / config.decisionEvery,
    ejectLossPercent: Math.round((1 - config.eject.pelletMass / config.eject.giftCost) * 100), // what a giver loses by taking its own pellet back
    giftNetGain: config.eject.giftBenefit - config.eject.giftCost, // what one gift adds to the world: the receiver gains more than the giver pays
    selfFeedLoss: config.eject.giftCost - config.eject.pelletMass,
    giftSucker: -config.eject.giftCost, // the four payoffs of a gift exchange, in mass
    giftReward: config.eject.giftBenefit - config.eject.giftCost,
    giftTemptation: config.eject.giftBenefit,
    pairUpkeepSavingPercent: Math.round((1 - pair / single) * 100),
    patchCount: config.world.patches ** 2,
    radiusAtSpawn: round(radius(config.spawn.mass)),
    speedAtSpawn: round(config.cell.speedFactor / Math.sqrt(config.spawn.mass)),
    visionAtSpawn: round(config.vision.base + config.vision.perRadius * radius(config.spawn.mass)),
    ejectRange: Math.round((config.eject.speed * config.eject.travelSeconds) / 2),
    maxSourceKB: config.strategy.maxSourceBytes / 1024,
    maxMemKB: config.strategy.maxMemBytes / 1024,
  };
}

export function templateContext(config, { origin = "", configVersion = 0 } = {}) {
  return { ...config, derived: derivedValues(config), origin, configVersion };
}

/** Replace {{path.to.value}} with values from the context. Unknown tokens are left and reported. */
export function render(markdown, context) {
  const unresolved = [];
  const text = markdown.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, dotted) => {
    let value = context;
    for (const part of dotted.split(".")) value = value != null && typeof value === "object" ? value[part] : undefined;
    if (value === undefined || value === null || typeof value === "object") {
      unresolved.push(dotted);
      return whole;
    }
    return String(value);
  });
  return { text, unresolved };
}

export function loadDocs(docsDir, context) {
  const pages = [];
  const unresolved = [];
  for (const slug of DOC_PAGES) {
    let raw;
    try {
      raw = fs.readFileSync(path.join(docsDir, `${slug}.md`), "utf8");
    } catch {
      continue;
    }
    const { text, unresolved: missing } = render(raw, context);
    unresolved.push(...missing.map((t) => `${slug}: ${t}`));
    const title = /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? slug;
    pages.push({ slug, title, markdown: text });
  }
  return { pages, unresolved };
}

export function parseExample(slug, source) {
  const problems = [];
  const m = /^(?:\s*#[^\n]*\n)*\s*("""|''')([\s\S]*?)\1/.exec(source);
  if (!m) return { problems: [`${slug}: the file must start with a docstring`] };
  const lines = m[2].split("\n").map((l) => l.trim()).filter(Boolean);
  const title = lines.shift();
  const fields = {};
  for (const line of lines) {
    const kv = /^(summary|concepts|level|try):\s*(.+)$/i.exec(line);
    if (kv) fields[kv[1].toLowerCase()] = kv[2].trim();
  }
  for (const key of ["summary", "concepts", "level", "try"]) if (!fields[key]) problems.push(`${slug}: the docstring needs a "${key}:" line`);
  if (!title) problems.push(`${slug}: the docstring needs a title on its first line`);
  if (fields.level && !LEVELS.has(fields.level)) problems.push(`${slug}: level must be one of ${[...LEVELS].join(", ")}`);
  const name = /^NAME\s*=\s*["']([^"']+)["']/m.exec(source)?.[1] ?? null;
  if (!name) problems.push(`${slug}: no NAME found`);
  return {
    problems,
    example: {
      slug,
      title,
      name,
      summary: fields.summary,
      concepts: (fields.concepts ?? "").split(",").map((c) => c.trim()).filter(Boolean),
      level: fields.level,
      tryThis: fields.try,
      source,
    },
  };
}

export function loadExamples(examplesDir) {
  let files = [];
  try {
    files = fs.readdirSync(examplesDir).filter((f) => f.endsWith(".py"));
  } catch {
    return { examples: [], problems: [] };
  }
  const rank = (slug) => {
    const i = EXAMPLE_ORDER.indexOf(slug);
    return i < 0 ? EXAMPLE_ORDER.length : i;
  };
  const slugs = files.map((f) => f.slice(0, -3)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const examples = [];
  const problems = [];
  for (const slug of slugs) {
    const parsed = parseExample(slug, fs.readFileSync(path.join(examplesDir, `${slug}.py`), "utf8"));
    problems.push(...parsed.problems);
    if (parsed.example && parsed.problems.length === 0) examples.push(parsed.example);
  }
  return { examples, problems };
}
