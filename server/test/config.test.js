import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PORT, ROOT, bindAddress, loadEnv } from "../src/config.js";
import { startTestServer } from "./helpers.js";

test("the defaults: an unusual port, and this machine only", () => {
  const env = loadEnv({});
  assert.equal(env.port, DEFAULT_PORT);
  assert.equal(env.host, "127.0.0.1");
  assert.notEqual(DEFAULT_PORT, 3000, "3000 is the port everything else already uses");
});

test("PORT and BIND_ADDRESS can be set, and nonsense is refused with a message that says what to do", () => {
  const env = loadEnv({ PORT: "4100", BIND_ADDRESS: "0.0.0.0" });
  assert.equal(env.port, 4100);
  assert.equal(env.host, "0.0.0.0");
  assert.equal(bindAddress("::1"), "::1");
  assert.equal(bindAddress("localhost"), "localhost");
  assert.equal(bindAddress("  "), "127.0.0.1", "blank counts as unset");
  assert.throws(() => bindAddress("everywhere"), /BIND_ADDRESS must be an IP address/);
  assert.throws(() => bindAddress("example.com"), /BIND_ADDRESS must be an IP address/);
  assert.throws(() => loadEnv({ PORT: "99999" }), /expected an integer/);
});

test("the dev proxy in web/vite.config.js points at the server's default port", () => {
  const vite = fs.readFileSync(path.join(ROOT, "web/vite.config.js"), "utf8");
  const match = /process\.env\.PORT \|\| (\d+)/.exec(vite);
  assert.ok(match, "vite.config.js should read PORT with a numeric default");
  assert.equal(Number(match[1]), DEFAULT_PORT);
});

/** Try to connect; resolves "open", "refused" or "timeout". */
function probe(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (e) => done(e.code === "ECONNREFUSED" ? "refused" : e.code));
  });
}

test("with no address given the server listens on loopback only: another address of this machine can't reach it", { timeout: 60_000 }, async () => {
  const logs = [];
  const srv = await startTestServer({ env: { host: undefined }, logs }); // a forgotten setting must never mean "every interface"
  try {
    assert.equal(srv.address, "127.0.0.1");
    assert.equal(logs.filter((l) => l.startsWith("warn:")).length, 0, logs.join("\n"));
    assert.equal(await probe("127.0.0.1", srv.port), "open");

    const lan = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i && i.family === "IPv4" && !i.internal);
    if (lan) {
      assert.notEqual(await probe(lan.address, srv.port), "open", `reachable at ${lan.address}, which is another machine's view of us`);
    }
  } finally {
    await srv.close();
  }
});

test("listening on every address is possible, and the server warns about the sandbox when it does", { timeout: 60_000 }, async () => {
  const logs = [];
  const srv = await startTestServer({ env: { host: "0.0.0.0" }, logs });
  try {
    assert.equal(srv.address, "0.0.0.0");
    assert.ok(logs.some((l) => /^warn: .*anyone who can reach this machine/.test(l) && /sandbox has not been independently reviewed/.test(l)), logs.join("\n"));
    assert.match(srv.url, /^http:\/\/localhost:\d+$/, "the printed address is one you can click");
    const res = await fetch(`${srv.url}/api/status`);
    assert.equal(res.status, 200);
  } finally {
    await srv.close();
  }
});
