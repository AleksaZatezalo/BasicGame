import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBots } from "./bots.js";
import { defaultPoolSize } from "./sandbox/pool.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Not 3000: that is where half the world's dev servers live. web/vite.config.js repeats this
// number for its proxy, and a test keeps the two equal.
export const DEFAULT_PORT = 3737;

const truthy = (v) => ["1", "true", "yes", "on"].includes(String(v ?? "").trim().toLowerCase());

function integer(value, fallback, min, max) {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`expected an integer from ${min} to ${max}, got "${value}"`);
  return n;
}

/** TRUST_PROXY: how many reverse proxies sit in front of the server (1 or "true" for the usual single one). */
export function proxyHops(value) {
  if (value === undefined || value === "") return 0;
  if (truthy(value)) return 1;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 10 ? n : 0;
}

/**
 * BIND_ADDRESS: the network address to listen on. The default accepts connections from this
 * machine only, because strategies are untrusted code; "0.0.0.0" opens the server to the network.
 */
export function bindAddress(value) {
  const v = String(value ?? "").trim();
  if (v === "") return "127.0.0.1";
  if (v === "localhost" || net.isIP(v) !== 0) return v;
  throw new Error(`BIND_ADDRESS must be an IP address such as 127.0.0.1 (this machine only) or 0.0.0.0 (the network), got "${v}"`);
}

/** Settings from environment variables. Relative paths are resolved from the project root. */
export function loadEnv(env = process.env) {
  const dbPath = env.DB_PATH ?? "data/arena.db";
  const bots = parseBots(env.HOUSE_BOTS, 20);
  return {
    port: integer(env.PORT, DEFAULT_PORT, 0, 65535),
    host: bindAddress(env.BIND_ADDRESS),
    dbPath: dbPath === ":memory:" ? dbPath : path.resolve(ROOT, dbPath),
    labDbPath: path.resolve(ROOT, env.LAB_DB_PATH || "data/lab.db"), // the experiment's results, read-only; the same file the lab command writes
    houseBots: bots.total, // how many; botMix says which ones, or is null to cycle through every example
    botMix: bots.mix,
    houseBotsSet: String(env.HOUSE_BOTS ?? "").trim() !== "", // asked for on purpose, so it replaces the mix the admin saved
    sandboxProcs: integer(env.SANDBOX_PROCS, defaultPoolSize(), 1, 16),
    trustProxy: proxyHops(env.TRUST_PROXY),
    registerLimit: integer(env.REGISTER_LIMIT, 30, 1, 1_000_000), // sign-ups per IP per hour
    webDist: path.join(ROOT, "web/dist"),
    docsDir: path.join(ROOT, "docs"),
    examplesDir: path.join(ROOT, "examples"),
  };
}
