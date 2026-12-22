// House bots: example strategies that keep the arena populated.
import { strategyKey } from "./sandbox/pool.js";

export const MAX_BOTS = 200;

/**
 * The HOUSE_BOTS setting. Either a number, meaning that many bots that cycle through every
 * example, or a list such as "friendly_tft:10,hunter:5,free_rider" meaning exactly those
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
      throw new Error(`HOUSE_BOTS: "${entry}" is not a bot. Write a number (20), or names with optional counts (friendly_tft:10,hunter:5,free_rider)`);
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
  const entry = (e) => ({
    slug: e.slug,
    name: e.name,
    strategy: { id: null, key: strategyKey(e.source), source: e.source, version: null },
  });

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

/** "hunter ×5, forager ×2", for the log. */
export function describeBots(plan) {
  const counts = new Map();
  for (const bot of plan) counts.set(bot.slug, (counts.get(bot.slug) ?? 0) + 1);
  return [...counts].map(([slug, count]) => `${slug} ×${count}`).join(", ");
}
