// Entry point. The version check comes first and the rest is imported afterwards, because an
// older Node would fail on `node:sqlite` with a message that says nothing about the real problem.
const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
  console.error(`Blob Arena needs Node.js 24 or newer; this is ${process.version}.`);
  process.exit(1);
}

const { parseArgs } = await import("node:util");
const { loadEnv } = await import("./config.js");
const { consoleLogger, createServer } = await import("./server.js");

let arena;
let env;
try {
  // `npm start -- --bots 30` is the same as HOUSE_BOTS=30 npm start, and wins over it
  const { values } = parseArgs({ options: { bots: { type: "string" } } });
  env = loadEnv(values.bots === undefined ? process.env : { ...process.env, HOUSE_BOTS: values.bots });
  arena = await createServer({ env });
} catch (e) {
  const usage = String(e?.code).startsWith("ERR_PARSE_ARGS");
  consoleLogger("error", `could not start: ${usage ? String(e.message).split(". To specify")[0] : (e?.message ?? e)}`);
  if (usage) consoleLogger("error", "the only option is --bots <number, or names such as hunter:5,forager:3>. Everything else is an environment variable; see the README.");
  if (e?.code === "EADDRINUSE") consoleLogger("error", `something else is already using port ${env.port}. Pick another one, for example: PORT=${env.port + 1} npm start`);
  if (e?.code === "EADDRNOTAVAIL") consoleLogger("error", `${env.host} is not an address of this machine. BIND_ADDRESS=127.0.0.1 listens on this machine only, BIND_ADDRESS=0.0.0.0 on every address.`);
  process.exit(1);
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    if (stopping) process.exit(1);
    stopping = true;
    consoleLogger("info", `${signal}: shutting down`);
    try {
      await arena.close();
    } finally {
      process.exit(0);
    }
  });
}
