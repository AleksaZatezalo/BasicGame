import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CONFIG } from "@arena/shared";
import WebSocket from "ws";
import { ROOT } from "../src/config.js";
import { createServer } from "../src/server.js";

export function merge(base, over) {
  if (over === undefined) return base;
  if (base === null || typeof base !== "object" || Array.isArray(base)) return over;
  const out = {};
  for (const k of Object.keys(base)) out[k] = merge(base[k], over[k]);
  return out;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The 10 ms call limit is wall-clock time, so on a busy machine a call occasionally runs late. A test
 * that expects success repeats the call a few times if, and only if, that is what went wrong; a real
 * fault is never retried.
 */
export async function retryLate(fn, isLate, tries = 4) {
  let result;
  for (let i = 0; i < tries; i++) {
    result = await fn();
    if (!isLate(result)) break;
  }
  return result;
}
/** A pool.run() result for a call that ran past the limit. */
export const callLate = (r) => r?.ok === false && r.kind === "timeout";
/** A check() result (or the /api/strategies/validate body) whose dry run ran past the limit. */
export const checkLate = (r) => r?.ok === false && (r.errors?.length ?? 0) === 0 && /limit|interrupted/.test(r.run?.error ?? "");

export async function until(fn, { timeout = 10_000, every = 50, message = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${message}`);
    await sleep(every);
  }
}

/** A real server on an ephemeral port with a throwaway database. `labRunner` says what to start sweeps with (see lab-runner.js). */
export async function startTestServer({ env = {}, config = {}, logs = [], labRunner } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arena-test-"));
  const fullEnv = {
    port: 0,
    host: "127.0.0.1",
    dbPath: path.join(dir, "arena.db"),
    labDbPath: path.join(dir, "lab.db"),
    houseBots: 0,
    sandboxProcs: 1,
    trustProxy: 0,
    registerLimit: 10_000,
    webDist: path.join(dir, "no-web-build"),
    docsDir: path.join(ROOT, "docs"),
    examplesDir: path.join(ROOT, "examples"),
    ...env,
  };
  const server = await createServer({
    env: fullEnv,
    config: merge(CONFIG, config),
    log: (level, message) => logs.push(`${level}: ${message}`),
    labRunner,
  });
  await server.ready;
  const close = async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ...server, close, logs, env: fullEnv, dir };
}

/** fetch with a cookie jar for one user. */
export function client(baseUrl) {
  let cookie = "";
  async function call(method, url, { body, headers = {}, raw = false } = {}) {
    const res = await fetch(baseUrl + url, {
      method,
      headers: {
        ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const eq = pair.indexOf("=");
      if (pair.slice(0, eq) === "sid") cookie = pair.slice(eq + 1) ? pair : "";
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    return { status: res.status, data, text, headers: res.headers };
  }
  return {
    call,
    get cookie() {
      return cookie;
    },
    get: (url, opts) => call("GET", url, opts),
    post: (url, body, opts) => call("POST", url, { body, ...opts }),
  };
}

export async function register(baseUrl, handle, password = "correct horse battery") {
  const c = client(baseUrl);
  const res = await c.post("/api/register", { handle, password });
  if (res.status !== 201) throw new Error(`register ${handle}: ${res.status} ${res.text}`);
  return { c, account: res.data.account, state: res.data.state };
}

/** A WebSocket that records everything it receives. */
export function openSocket(baseUrl, { cookie = "", origin, headers = {} } = {}) {
  const url = `${baseUrl.replace(/^http/, "ws")}/ws`;
  const ws = new WebSocket(url, { headers: { ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}), ...headers } });
  const events = new EventEmitter();
  const messages = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    messages.push(msg);
    events.emit("message", msg);
  });
  const opened = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
    ws.once("unexpected-response", (req, res) => reject(new Error(`refused: ${res.statusCode}`)));
  });
  return {
    ws,
    messages,
    opened,
    of: (type) => messages.filter((m) => m.type === type),
    last: (type) => messages.findLast((m) => m.type === type),
    waitFor: (predicate, timeout = 10_000) =>
      new Promise((resolve, reject) => {
        const hit = messages.find(predicate);
        if (hit) return resolve(hit);
        const timer = setTimeout(() => {
          events.off("message", on);
          reject(new Error("timed out waiting for a WebSocket message"));
        }, timeout);
        const on = (m) => {
          if (predicate(m)) {
            clearTimeout(timer);
            events.off("message", on);
            resolve(m);
          }
        };
        events.on("message", on);
      }),
    close: () => ws.close(),
  };
}

export const FORAGER = `import math

NAME = "Test Forager"

def tick(view, mem, rng):
    mem["calls"] = mem.get("calls", 0) + 1
    print("call", mem["calls"])
    if view.food:
        f = view.food[0]
        return {"move": math.atan2(f.y - view.me.y, f.x - view.me.x)}
    return {"move": rng.random() * 6.28}
`;

export const CRASHER = `NAME = "Crasher"

def tick(view, mem, rng):
    print("about to fail at", view.t)
    return {"move": 1 / 0}
`;
