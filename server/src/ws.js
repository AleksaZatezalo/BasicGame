// WebSocket endpoint /ws. Server to client only. Anyone who connects, with an account or without,
// can watch: the live field and the leaderboard go to everybody, and a logged-in client also
// gets the state of its own blob.
import { WebSocketServer } from "ws";
import { clientIp, parseCookies, sameOrigin, SESSION_COOKIE, sessionKey } from "./auth.js";

const MAX_BUFFERED = 2_000_000;
const MAX_PER_IP = 30;

export function attachWebSocket({ server, host, store, config, trustProxy = 0, log = () => {} }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 });
  const clients = new Set();
  const perIp = new Map();

  const send = (client, text) => {
    const { ws } = client;
    if (ws.readyState === ws.OPEN && ws.bufferedAmount < MAX_BUFFERED) ws.send(text);
  };
  const sendJson = (client, value) => send(client, JSON.stringify(value));
  const broadcast = (text) => {
    for (const client of clients) send(client, text);
  };

  const hello = JSON.stringify({
    type: "hello",
    world: { width: config.world.width, height: config.world.height, patches: config.world.patches },
    radiusFactor: config.cell.radiusFactor,
    snapshotHz: config.snapshotHz,
  });

  server.on("upgrade", (req, socket, head) => {
    let pathname = "";
    try {
      pathname = new URL(req.url, "http://localhost").pathname;
    } catch {
      // handled below
    }
    if (pathname !== "/ws") {
      socket.destroy();
      return;
    }
    const ip = clientIp(req, trustProxy);
    if (!sameOrigin(req) || (perIp.get(ip) ?? 0) >= MAX_PER_IP) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      const account = sid ? store.sessionAccount(sessionKey(sid), Date.now()) : null;
      const client = { ws, ip, accountId: account?.id ?? null, alive: true };
      clients.add(client);
      perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
      ws.on("pong", () => {
        client.alive = true;
      });
      ws.on("message", () => {}); // clients never send anything
      ws.on("error", () => {});
      ws.on("close", () => {
        clients.delete(client);
        const n = (perIp.get(ip) ?? 1) - 1;
        if (n <= 0) perIp.delete(ip);
        else perIp.set(ip, n);
      });
      send(client, hello);
      if (client.accountId != null) sendJson(client, { type: "state", state: host.publicState(client.accountId) });
      sendJson(client, { type: "leaderboard", rows: host.leaderboardRows });
      // Catch up on the field. This client alone gets the full picture; everybody else is already
      // on the stream of changes, so connecting costs the others nothing.
      send(client, host.rosterFull());
      const field = host.snapshotFull();
      if (field) send(client, field);
    });
  });

  host.on("snapshot", (text) => broadcast(text));
  host.on("roster", (text) => broadcast(text));
  host.on("leaderboard", (text) => broadcast(text));
  host.on("state", (accountId) => {
    for (const client of clients) if (client.accountId === accountId) sendJson(client, { type: "state", state: host.publicState(accountId) });
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  return {
    clientCount: () => clients.size,
    /** Used on logout: the sockets were authenticated by a session that no longer exists. */
    disconnectAccount(accountId) {
      for (const client of clients) if (client.accountId === accountId) client.ws.close(4001, "logged out");
    },
    close() {
      clearInterval(heartbeat);
      for (const client of clients) client.ws.terminate();
      wss.close();
    },
  };
}
