// A sandbox process: Pyodide plus harness.py, serving the parent over IPC.
//
// It is started by pool.js as `node --permission --allow-worker --allow-fs-read=<this directory>
// --allow-fs-read=<pyodide> child.js <pyodideDir> <limitsJson>` with an empty environment, so it
// has no file writes, no child processes and no secrets. Strategy source is untrusted; see
// harness.py for the other layers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const here = path.dirname(fileURLToPath(import.meta.url));
const [pyodideDir, limitsJson] = process.argv.slice(2);
const limits = JSON.parse(limitsJson);

// Pyodide's runtime reads the fs flag constants through process.binding("constants"), which the
// permission model blocks. Serve that one thing and refuse the rest.
process.binding = (name) => {
  if (name === "constants") return { fs: fs.constants };
  throw new Error(`process.binding(${name}) is not available`);
};

process.on("disconnect", () => process.exit(0));
process.on("uncaughtException", (e) => {
  process.stderr.write(`sandbox crashed: ${e?.stack ?? e}\n`);
  process.exit(1);
});

// Pyodide fetches packages with the global fetch, and Node has no network permission. A strategy
// that got out of Python could otherwise reach any host this machine can. Pyodide boots without it.
for (const name of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]) delete globalThis[name];

// [0] Pyodide's interrupt flag, [1] call sequence, [2] limit in ms (see watchdog.js)
const sab = new SharedArrayBuffer(16);
const ctl = new Int32Array(sab);
new Worker(path.join(here, "watchdog.js"), { workerData: { sab }, resourceLimits: { maxOldGenerationSizeMb: 8 } }).unref();

const { loadPyodide } = await import(pathToFileURL(path.join(pyodideDir, "pyodide.mjs")).href);
const py = await loadPyodide({
  indexURL: pyodideDir,
  jsglobals: Object.create(null), // Python's `js` module sees an empty object, not Node's globals
  stdout: () => {},
  stderr: () => {},
});
py.setInterruptBuffer(new Int32Array(sab, 0, 1));

py.globals.set("__harness_source__", fs.readFileSync(path.join(here, "harness.py"), "utf8"));
py.runPython(`
import sys, types
_module = types.ModuleType("harness")
exec(compile(__harness_source__, "harness.py", "exec"), _module.__dict__)
sys.modules["harness"] = _module
del _module, __harness_source__
`);
const harness = py.pyimport("harness");
harness.configure(JSON.stringify(limits));
const scenarios = JSON.parse(harness.scenarios());

// The call limit covers parsing the view and serialising mem as well as the strategy, so the
// watchdog gets a little slack; harness.py enforces the exact limit on the strategy's own time.
const watchdogMs = (limits.max_call_ms ?? 10) + 4;

function arm(limitMs) {
  Atomics.store(ctl, 0, 0);
  Atomics.store(ctl, 2, Math.max(1, Math.ceil(limitMs)));
  Atomics.add(ctl, 1, 1);
  Atomics.notify(ctl, 1);
}

function disarm() {
  Atomics.add(ctl, 1, 1);
  Atomics.notify(ctl, 1);
  Atomics.store(ctl, 0, 0);
}

const fail = (kind, error) => ({ ok: false, kind, error, prints: [] });

// After a fatal interpreter error (for example a denied system call) Pyodide can't be used again.
// Finish replying, then exit so the pool starts a fresh process.
let broken = false;

// call: { key, view (object or JSON text), mem (JSON text), seed }
function runCall(call, limitMs = watchdogMs) {
  let viewJson;
  try {
    viewJson = typeof call.view === "string" ? call.view : JSON.stringify(call.view);
  } catch {
    return fail("internal", "the view could not be serialised");
  }
  arm(limitMs);
  let text;
  try {
    text = harness.call(call.key, viewJson, call.mem ?? "{}", call.seed >>> 0);
  } catch (e) {
    disarm();
    const message = String(e?.message ?? e);
    if (/fatal/i.test(message)) broken = true;
    const last = message.split("\n").filter(Boolean).pop() ?? message;
    return fail(/KeyboardInterrupt/.test(message) ? "timeout" : "internal", last.slice(0, 200));
  }
  disarm();
  try {
    const nl = text.indexOf("\n");
    const meta = JSON.parse(nl === -1 ? text : text.slice(0, nl));
    if (meta.ok) meta.mem = text.slice(nl + 1);
    return meta;
  } catch {
    return fail("internal", "unreadable reply from the interpreter");
  }
}

function load(key, source) {
  try {
    return JSON.parse(harness.load(key, source));
  } catch (e) {
    return { ok: false, name: null, errors: [{ line: 1, col: 1, message: `could not load: ${String(e?.message ?? e).slice(0, 120)}` }] };
  }
}

function runBatch({ calls, limitMs }) {
  const out = [];
  for (const call of calls) {
    if (call.source !== undefined) {
      const loaded = load(call.key, call.source);
      if (!loaded.ok) {
        out.push(fail("load", loaded.errors[0]?.message ?? "the strategy did not load"));
        continue;
      }
    }
    out.push(runCall(call, limitMs));
  }
  return out;
}

// Validation plus a dry run on the sample scenarios, each call timed and interrupted like a live one.
function runCheck({ source }) {
  const key = "__check";
  const loaded = load(key, source);
  if (!loaded.ok) return { ok: false, name: null, errors: loaded.errors, run: null };
  let mem = "{}";
  let worst = 0;
  let action = null;
  let error = null;
  const prints = [];
  for (const [i, scenario] of scenarios.entries()) {
    const r = runCall({ key, view: scenario.view, mem, seed: 1000 + i });
    prints.push(...(r.prints ?? []));
    if (!r.ok) {
      error = `${r.error} (while trying: ${scenario.name})`;
      break;
    }
    mem = r.mem;
    worst = Math.max(worst, r.ms);
    action = r.action;
  }
  harness.forget(key);
  return {
    ok: error === null,
    name: loaded.name,
    errors: [],
    run: { ok: error === null, ms: worst, action, prints: prints.slice(0, 20), error },
  };
}

function warmUp() {
  const key = "__warm";
  load(key, 'NAME = "warm"\ndef tick(view, mem, rng):\n    n = 0.0\n    for b in view.blobs:\n        n += b.mass\n    return {"move": n % 6.0}\n');
  const view = JSON.stringify(scenarios[scenarios.length - 1].view);
  for (let i = 0; i < 40; i++) runCall({ key, view, mem: "{}", seed: i }, 1000);
  harness.forget(key);
}

const reply = (id, body) => process.send({ id, rss: process.memoryUsage.rss(), broken, ...body });

process.on("message", (msg) => {
  try {
    if (msg.op === "batch") reply(msg.id, { results: runBatch(msg) });
    else if (msg.op === "check") reply(msg.id, { result: runCheck(msg) });
    else if (msg.op === "load") reply(msg.id, { result: load("__load", msg.source) });
    else reply(msg.id, { error: `unknown op ${msg.op}` });
  } catch (e) {
    if (/fatal/i.test(String(e?.message ?? e))) broken = true;
    reply(msg.id, { error: String(e?.message ?? e).slice(0, 200) });
  }
  if (broken) setTimeout(() => process.exit(1), 20);
});

warmUp();
process.send({ type: "ready", rss: process.memoryUsage.rss() });
