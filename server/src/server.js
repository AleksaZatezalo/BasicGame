import http from "node:http";
import { CONFIG } from "@arena/shared";
import { createApp } from "./app.js";
import { loadExamples } from "./docs.js";
import { botEntry, describeBots, mixOf, planBots, planFromMix } from "./bots.js";
import { Store } from "./db.js";
import { GameHost } from "./game.js";
import { SandboxPool } from "./sandbox/pool.js";
import { attachWebSocket } from "./ws.js";

export function consoleLogger(level, message) {
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
  (level === "error" || level === "warn" ? console.error : console.log)(line);
}

/**
 * Compose everything. `env` is the result of loadEnv(); tests pass their own (a temporary
 * database, port 0, few sandbox processes), and may say what to start sweeps with (`labRunner`).
 */
export async function createServer({ env, config = CONFIG, log = consoleLogger, labRunner }) {
  // Decide who the house bots are first: a name that isn't an example stops startup before anything is opened.
  const { examples, problems } = loadExamples(env.examplesDir);
  if (problems.length > 0) log("warn", `examples with problems: ${problems.join("; ")}`);
  const wanted = planBots({ total: env.houseBots, mix: env.botMix ?? null }, examples);
  if (wanted.length > config.capacity) log("warn", `HOUSE_BOTS asks for ${wanted.length} bots but the arena holds ${config.capacity}; starting ${config.capacity}`);
  if (env.houseBots > 0 && wanted.length === 0) log("warn", "HOUSE_BOTS is set but there are no examples to run");

  const store = new Store(env.dbPath);
  const ended = store.endStaleLives(Date.now());
  if (ended > 0) log("info", `${ended} lives were still open from the last run and are recorded as ended by a restart`);

  // Which bots: what was asked for on this start, if anything; otherwise the mix the admin last set;
  // otherwise the default. Either way the mix that runs is the one that is saved for next time.
  let botPlan = wanted.slice(0, config.capacity);
  let botSource = "";
  if (env.houseBotsSet) {
    store.setSetting("bots", JSON.stringify(mixOf(botPlan)));
  } else {
    let saved = null;
    try {
      saved = JSON.parse(store.getSetting("bots") ?? "null");
    } catch {
      log("warn", "the saved bot mix could not be read; using the default");
    }
    if (saved && typeof saved === "object") {
      const { plan, unknown } = planFromMix(saved, examples);
      if (unknown.length > 0) log("warn", `the saved bot mix names ${unknown.map((s) => `"${s}"`).join(", ")}, which ${unknown.length > 1 ? "are not examples" : "is not an example"} any more; leaving ${unknown.length > 1 ? "them" : "it"} out`);
      botPlan = plan.slice(0, config.capacity);
      botSource = ", the mix the admin saved";
    }
  }

  const validator = new SandboxPool({ size: 1, config, log });
  const host = new GameHost({
    store,
    config,
    botPlan,
    catalog: examples.map(botEntry),
    sandboxProcs: env.sandboxProcs,
    log,
  });

  const server = http.createServer();
  const ws = attachWebSocket({ server, host, store, config, trustProxy: env.trustProxy, log });
  const app = createApp({ store, host, validator, ws, env, config, log, labRunner });
  server.on("request", app);

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      // Loopback unless the operator says otherwise; a missing host would mean every interface.
      server.listen(env.port, env.host ?? "127.0.0.1", resolve);
    });
  } catch (e) {
    store.close();
    throw e;
  }
  const { address, port } = server.address();
  const loopback = address === "::1" || address.startsWith("127.");
  const wildcard = address === "::" || address === "0.0.0.0";
  const url = `http://${loopback || wildcard ? "localhost" : address.includes(":") ? `[${address}]` : address}:${port}`;
  log("info", `listening on ${url} (starting the sandbox, this takes a few seconds)`);
  if (!loopback) {
    log(
      "warn",
      `listening on ${address}, so anyone who can reach this machine on port ${port} can register and upload code. ` +
        "Strategies are untrusted and the sandbox has not been independently reviewed: expose this only to people you trust, or run it in a container with no outbound network (see the README).",
    );
  }
  const starting = Promise.all([validator.start(), host.start()]);
  starting.then(
    () => log("info", `ready: ${botPlan.length} house bots${botPlan.length > 0 ? ` (${describeBots(botPlan)})` : ""}, ${env.sandboxProcs} sandbox processes${botSource}`),
    (e) => log("error", `startup failed: ${e?.stack ?? e}`),
  );

  let closing = null;
  const close = () =>
    (closing ??= (async () => {
      ws.close();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await app.locals.stop();
      await host.stop();
      validator.close();
      store.close();
    })());

  return { port, address, url, store, host, validator, app, ws, close, ready: starting };
}
