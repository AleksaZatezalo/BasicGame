// House bots: example strategies that keep the arena populated.
import { strategyKey } from "./sandbox/pool.js";

export const MAX_BOTS = 200;

/**
 * The HOUSE_BOTS setting. Either a number, meaning that many bots that cycle through every
 * example, or a list such as "hunter:10,forager:5,free_rider" meaning exactly those
 * (a bare name is one bot). Returns { total, mix }; `mix` is null for a plain number.
 */
export function parseBots(value, fallback = 20) {
  const text = String(value ?? "").trim();
  if (text === "") return { total: fallback, mix: null };

  if (/^\d+$/.test(text)) {
    const total = Number(text);
    if (total > MAX_BOTS) throw new Error(`HOUSE_BOTS must be from 0 to ${MAX_BOTS}, got ${total}`);
    return { total, mix: null };
  }

  const counts = new Map();
  for (const part of text.split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    const match = /^([a-z0-9_]+)\s*(?::\s*(\d+))?$/i.exec(entry);
    if (!match) {
      throw new Error(`HOUSE_BOTS: "${entry}" is not a bot. Write a number (20), or names with optional counts (hunter:10,forager:5,free_rider)`);
    }
    const slug = match[1].toLowerCase();
    counts.set(slug, (counts.get(slug) ?? 0) + (match[2] === undefined ? 1 : Number(match[2])));
  }
  const mix = [...counts].filter(([, count]) => count > 0).map(([slug, count]) => ({ slug, count }));
  const total = mix.reduce((sum, { count }) => sum + count, 0);
  if (total > MAX_BOTS) throw new Error(`HOUSE_BOTS asks for ${total} bots; the most is ${MAX_BOTS}`);
  return { total, mix };
}

/**
 * One entry per bot to run: { slug, name, strategy }. With a mix the bots are exactly those
 * examples; with a plain number they cycle through all of them in order.
 */
export function planBots({ total, mix }, examples) {
  const entry = botEntry;

  if (mix) {
    const bySlug = new Map(examples.map((e) => [e.slug, e]));
    const unknown = mix.filter(({ slug }) => !bySlug.has(slug)).map(({ slug }) => `"${slug}"`);
    if (unknown.length > 0) {
      throw new Error(
        `HOUSE_BOTS names ${unknown.join(", ")}, which ${unknown.length > 1 ? "are not examples" : "is not an example"}. ` +
          `The examples are: ${examples.map((e) => e.slug).join(", ")}`,
      );
    }
    return mix.flatMap(({ slug, count }) => Array.from({ length: count }, () => entry(bySlug.get(slug))));
  }
  if (examples.length === 0) return [];
  return Array.from({ length: total }, (_, i) => entry(examples[i % examples.length]));
}

/** One house bot for an example: what the arena needs to start it. */
export function botEntry(example) {
  return {
    slug: example.slug,
    name: example.name,
    strategy: { id: null, key: strategyKey(example.source), source: example.source, version: null },
  };
}

/** The bots of a plan as counts, { hunter: 5, forager: 2 }, in the order they first appear. */
export function mixOf(plan) {
  const counts = {};
  for (const bot of plan) counts[bot.slug] = (counts[bot.slug] ?? 0) + 1;
  return counts;
}

/**
 * The plan for a saved mix. A name that is not an example any more (it was renamed or removed since
 * the mix was saved) is left out and reported, so that one stale name can't stop the arena starting.
 */
export function planFromMix(counts, examples) {
  const bySlug = new Map(examples.map((e) => [e.slug, e]));
  const plan = [];
  const unknown = [];
  for (const [slug, count] of Object.entries(counts ?? {})) {
    const example = bySlug.get(slug);
    if (!example) {
      unknown.push(slug);
      continue;
    }
    for (let i = 0; i < count && plan.length < MAX_BOTS; i++) plan.push(botEntry(example));
  }
  return { plan, unknown };
}

/**
 * A mix from a request, { slug: count }, checked: counts are whole numbers, every name is one of
 * `slugs`, and the total is at most `max`. Gives { mix } with the zeros left out, or { error }.
 */
export function checkMix(counts, slugs, max) {
  if (counts === null || typeof counts !== "object" || Array.isArray(counts)) {
    return { error: 'Send the mix as an object of counts, for example {"mix": {"hunter": 5, "forager": 3}}.' };
  }
  const mix = {};
  let total = 0;
  for (const [slug, count] of Object.entries(counts)) {
    if (!slugs.includes(slug)) return { error: `"${slug}" is not an example. The examples are: ${slugs.join(", ")}.` };
    if (!Number.isInteger(count) || count < 0) return { error: `The count for "${slug}" must be a whole number, 0 or more.` };
    if (count > 0) mix[slug] = count;
    total += count;
  }
  if (total > max) return { error: `That is ${total} bots and the arena takes at most ${max}.` };
  return { mix };
}

/** "hunter ×5, forager ×2", for the log. */
export function describeBots(plan) {
  const counts = new Map();
  for (const bot of plan) counts.set(bot.slug, (counts.get(bot.slug) ?? 0) + 1);
  return [...counts].map(([slug, count]) => `${slug} ×${count}`).join(", ");
}
