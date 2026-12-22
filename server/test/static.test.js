import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startTestServer } from "./helpers.js";

test("the built web app is served, with deep links and long caching for hashed assets", { timeout: 60_000 }, async () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "arena-dist-"));
  fs.mkdirSync(path.join(dist, "assets"));
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Arena</title><div id=root></div>");
  fs.writeFileSync(path.join(dist, "assets", "app-abc123.js"), "console.log('app')");
  fs.writeFileSync(path.join(dist, "robots.txt"), "User-agent: *\n");
  const srv = await startTestServer({ env: { webDist: dist } });
  try {
    const get = (p, init) => fetch(srv.url + p, init);

    const index = await get("/");
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type"), /text\/html/);
    assert.match(await index.text(), /<div id=root>/);
    assert.match(index.headers.get("content-security-policy"), /script-src 'self'/, "the page carries the real policy, not a 404's");

    assert.equal((await get("/", { method: "HEAD" })).status, 200, "HEAD works too (uptime monitors use it)");
    const deep = await get("/docs/rules");
    assert.equal(deep.status, 200, "a deep link loads the app, which then routes");
    assert.match(await deep.text(), /<div id=root>/);
    assert.equal((await get("/lives/12")).status, 200);

    const asset = await get("/assets/app-abc123.js");
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control"), /immutable/);
    assert.match(asset.headers.get("content-type"), /javascript/);
    assert.equal((await get("/robots.txt")).status, 200);

    const missingApi = await get("/api/nothing");
    assert.equal(missingApi.status, 404);
    assert.equal((await missingApi.json()).error, "Not found", "unknown API routes answer with JSON, never with the app");
    assert.equal((await get("/nope", { method: "POST" })).status, 404, "only GET and HEAD fall back to the app");
    assert.equal((await get("/api/me")).headers.get("cache-control"), "no-store");
  } finally {
    await srv.close();
    fs.rmSync(dist, { recursive: true, force: true });
  }
});

test("the web app is served from a project that lives under a folder whose name starts with a dot", { timeout: 60_000 }, async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), ".arena-dot-"));
  const dist = path.join(parent, "web", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Arena</title><div id=root></div>");
  const srv = await startTestServer({ env: { webDist: dist } });
  try {
    for (const url of ["/", "/lab", "/docs/rules"]) {
      const res = await fetch(srv.url + url);
      assert.equal(res.status, 200, url);
      assert.match(await res.text(), /<div id=root>/, url);
    }
  } finally {
    await srv.close();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test("without a build, the root says what to do", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const res = await fetch(srv.url + "/");
    assert.equal(res.status, 200);
    assert.match(await res.text(), /npm run build/);
    assert.equal((await fetch(srv.url + "/anything-else")).status, 404);
  } finally {
    await srv.close();
  }
});
