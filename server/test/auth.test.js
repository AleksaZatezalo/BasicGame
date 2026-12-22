import test from "node:test";
import assert from "node:assert/strict";
import { bearerToken, clientIp, hashPassword, newApiToken, parseCookies, sameOrigin, sessionCookie, sessionKey, verifyPassword } from "../src/auth.js";
import { proxyHops } from "../src/config.js";
import { openSocket, startTestServer } from "./helpers.js";

const req = (headers = {}, remoteAddress = "10.0.0.1") => ({ headers, socket: { remoteAddress } });

test("TRUST_PROXY is a number of proxy hops", () => {
  assert.equal(proxyHops(undefined), 0);
  assert.equal(proxyHops(""), 0);
  assert.equal(proxyHops("true"), 1);
  assert.equal(proxyHops("1"), 1);
  assert.equal(proxyHops("2"), 2);
  for (const bad of ["0", "no", "false", "-1", "1.5", "99", "abc"]) assert.equal(proxyHops(bad), 0, bad);
});

test("the client address comes from the socket, or from the right of X-Forwarded-For behind proxies", () => {
  const forwarded = req({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
  assert.equal(clientIp(forwarded, 0), "10.0.0.1", "without a trusted proxy the header is just a claim");
  assert.equal(clientIp(forwarded, 1), "203.0.113.9", "one proxy: the entry it appended");
  assert.equal(clientIp(forwarded, 2), "6.6.6.6", "two proxies: one further left");
  assert.equal(clientIp(forwarded, 5), "6.6.6.6", "more hops than entries: the leftmost");
  assert.equal(clientIp(req({}), 1), "10.0.0.1", "no header: the socket");
  assert.equal(clientIp({ headers: {}, socket: {} }, 0), "?");
});

test("cookies, bearer tokens and origins are read strictly", () => {
  assert.deepEqual(parseCookies("a=1; sid=abc%20def; broken=%E0%A4%A; a=2"), { a: "1", sid: "abc def" }, "first value wins, bad encodings are dropped");
  assert.deepEqual(parseCookies(undefined), {});
  assert.equal(bearerToken("Bearer ba_123"), "ba_123");
  assert.equal(bearerToken("bearer ba_123"), "ba_123");
  assert.equal(bearerToken("Basic abc"), null);
  assert.equal(bearerToken("Bearer a b"), null);
  assert.equal(sameOrigin(req({ host: "arena.test" })), true, "no Origin header: not a browser cross-site request");
  assert.equal(sameOrigin(req({ host: "arena.test", origin: "https://arena.test" })), true);
  assert.equal(sameOrigin(req({ host: "arena.test", origin: "https://evil.test" })), false);
  assert.equal(sameOrigin(req({ host: "arena.test", origin: "not a url" })), false);
  assert.match(sessionCookie("abc", { secure: true }), /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.match(sessionCookie("", { clear: true }), /Max-Age=0/);
});

test("passwords are salted and checked in constant time; tokens and session keys are unguessable", async () => {
  const a = await hashPassword("correct horse battery");
  const b = await hashPassword("correct horse battery");
  assert.notDeepEqual(a.hash, b.hash, "a fresh salt each time");
  assert.equal(await verifyPassword("correct horse battery", a.salt, a.hash), true);
  assert.equal(await verifyPassword("correct horse batterz", a.salt, a.hash), false);
  assert.match(newApiToken(), /^ba_[0-9a-f]{48}$/);
  assert.notEqual(newApiToken(), newApiToken());
  assert.notEqual(sessionKey("abc"), "abc", "only a hash of the session id is stored");
  assert.equal(sessionKey("abc"), sessionKey("abc"));
});

test("behind a trusted proxy, the watcher cap counts each forwarded client separately", { timeout: 60_000 }, async () => {
  const srv = await startTestServer({ env: { trustProxy: 1 } });
  try {
    const open = async (xff) => {
      const s = openSocket(srv.url, { headers: { "x-forwarded-for": xff } });
      await s.opened;
      return s;
    };
    const mine = [];
    for (let i = 0; i < 31; i++) mine.push(await open(`198.51.100.${i}`));
    assert.equal(mine.length, 31, "31 different clients behind one proxy are all admitted (the cap is 30 per client)");
    for (const s of mine) s.close();

    const same = [];
    for (let i = 0; i < 30; i++) same.push(await open("198.51.100.200"));
    await assert.rejects(open("198.51.100.200"), /refused: 403/, "the 31st socket of one client is refused");
    for (const s of same) s.close();
  } finally {
    await srv.close();
  }
});

test("without a trusted proxy, a forged X-Forwarded-For can't dodge the cap", { timeout: 60_000 }, async () => {
  const srv = await startTestServer();
  try {
    const open = async (xff) => {
      const s = openSocket(srv.url, { headers: { "x-forwarded-for": xff } });
      await s.opened;
      return s;
    };
    const sockets = [];
    for (let i = 0; i < 30; i++) sockets.push(await open(`198.51.100.${i}`));
    await assert.rejects(open("198.51.100.99"), /refused: 403/);
    for (const s of sockets) s.close();
  } finally {
    await srv.close();
  }
});
