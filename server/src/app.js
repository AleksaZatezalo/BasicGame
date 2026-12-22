import fs from "node:fs";
import path from "node:path";
import express from "express";
import {
  HANDLE_PATTERN,
  PASSWORD_MAX,
  PASSWORD_MIN,
  SESSION_COOKIE,
  SESSION_DAYS,
  bearerToken,
  hashPassword,
  newApiToken,
  newSessionId,
  parseCookies,
  sameOrigin,
  sessionCookie,
  sessionKey,
  verifyAgainstNobody,
  verifyPassword,
} from "./auth.js";
import { loadDocs, loadExamples, templateContext } from "./docs.js";
import { GameError } from "./game.js";
import { HttpError } from "./http-error.js";
import { createLab } from "./lab.js";
import { createLabRunner } from "./lab-runner.js";
import { strategyKey } from "./sandbox/pool.js";
import { Limiter } from "./ratelimit.js";

const r1 = (v) => (v == null ? v : Math.round(v * 10) / 10);
const HOUR = 3_600_000;

const parseId = (value) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "Not found");
  return n;
};

const json = (text, fallback) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

/**
 * The HTTP API and, when the web app has been built, the web app itself.
 * `validator` is a SandboxPool used for upload checks (the game has its own pool).
 * `labRunner` is for tests: what to start sweeps with instead of the real runner (see lab-runner.js).
 */
export function createApp({ store, host, validator, ws, env, config, log = () => {}, labRunner: labRunnerOptions = {} }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", env.trustProxy || false);

  const limiters = {
    register: new Limiter({ max: env.registerLimit ?? 30, windowMs: HOUR }),
    loginIp: new Limiter({ max: 30, windowMs: 10 * 60_000 }),
    loginHandle: new Limiter({ max: 10, windowMs: 10 * 60_000 }),
    upload: new Limiter({ max: 40, windowMs: HOUR }),
    validate: new Limiter({ max: 30, windowMs: 60_000 }),
    spawn: new Limiter({ max: 120, windowMs: HOUR }),
    terminate: new Limiter({ max: 120, windowMs: HOUR }),
    admin: new Limiter({ max: 600, windowMs: HOUR }),
    lab: new Limiter({ max: 300, windowMs: 60_000 }),
    labHeavy: new Limiter({ max: 60, windowMs: 60_000 }),
    labRun: new Limiter({ max: 30, windowMs: HOUR }),
  };
  app.locals.limiters = limiters;

  const limit = (name, key) => (req, res, next) => {
    const result = limiters[name].hit(key(req));
    if (!result.ok) throw new HttpError(429, "Too many requests. Slow down a little.", { retryMs: result.retryMs });
    next();
  };
  const byIp = (req) => req.ip ?? "?";
  const byAccount = (req) => `a${req.account.id}`;

  const lab = createLab({ dbPath: env.labDbPath ?? null, log, limits: { light: limit("lab", byIp), heavy: limit("labHeavy", byIp) } });
  const labRunner = createLabRunner({ dbPath: env.labDbPath ?? null, log, onChange: () => lab.changed(), ...labRunnerOptions });

  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        "connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    next();
  });

  app.use(express.json({ limit: "64kb" }));
  app.use(express.text({ type: ["text/x-python", "text/plain", "text/x-script.python", "application/x-python-code"], limit: "64kb" }));

  // Who is calling: a session cookie, or an API token (only accepted for uploads).
  app.use((req, res, next) => {
    req.account = null;
    req.authKind = null;
    const token = bearerToken(req.headers.authorization);
    if (token) {
      const account = store.accountByToken(token);
      if (account) {
        req.account = account;
        req.authKind = "token";
      }
    } else {
      const sid = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (sid) {
        const account = store.sessionAccount(sessionKey(sid), Date.now());
        if (account) {
          req.account = account;
          req.authKind = "session";
          req.sessionKey = sessionKey(sid);
        }
      }
    }
    // Browsers attach cookies to cross-site requests; refuse state changes that didn't start here.
    if (req.authKind === "session" && !["GET", "HEAD", "OPTIONS"].includes(req.method) && !sameOrigin(req)) {
      throw new HttpError(403, "Cross-site request refused");
    }
    next();
  });

  const needSession = (req, res, next) => {
    if (req.authKind !== "session") throw new HttpError(401, "Log in first");
    next();
  };
  const needAccount = (req, res, next) => {
    if (!req.account) throw new HttpError(401, "Log in first, or send your API token as a Bearer token");
    next();
  };

  // The admin runs the arena. A session is required (never an API token: tokens are for uploads), and
  // the first account ever registered is the admin.
  const needAdmin = [
    needSession,
    (req, res, next) => {
      if (!req.account.is_admin) throw new HttpError(403, "Only the arena's admin can do that.");
      next();
    },
  ];

  const origin = (req) => `${req.protocol}://${req.get("host")}`;
  const publicAccount = (a) => ({ id: a.id, handle: a.handle, apiToken: a.api_token, isAdmin: Boolean(a.is_admin) });
  const startSession = (req, res, account) => {
    const sid = newSessionId();
    store.createSession(sessionKey(sid), account.id, Date.now() + SESSION_DAYS * 24 * HOUR);
    res.set("Set-Cookie", sessionCookie(sid, { secure: req.secure }));
  };

  // ---- public information ---------------------------------------------------------------------

  app.get("/api/config", (req, res) => {
    res.json({ configVersion: host.configVersion, config });
  });

  app.get("/api/status", (req, res) => {
    res.json({ ok: true, arena: host.status(), validator: validator.stats() });
  });

  app.get("/api/docs", (req, res) => {
    const { pages, unresolved } = loadDocs(env.docsDir, templateContext(config, { origin: origin(req), configVersion: host.configVersion }));
    if (unresolved.length > 0) log("warn", `docs use unknown tokens: ${unresolved.join(", ")}`);
    res.json({ pages });
  });

  app.get("/api/examples", (req, res) => {
    const { examples, problems } = loadExamples(env.examplesDir);
    if (problems.length > 0) log("warn", `examples with problems: ${problems.join("; ")}`);
    res.json({ examples });
  });

  app.get("/api/leaderboard/live", (req, res) => {
    res.json({ rows: host.leaderboardRows });
  });

  app.get("/api/leaderboard/history", (req, res) => {
    const window = req.query.window === "24h" ? "24h" : "all";
    const sort = ["peak", "life", "kills"].includes(req.query.sort) ? req.query.sort : "peak";
    const now = Date.now();
    const rows = store.history({ since: window === "24h" ? now - 24 * HOUR : 0, sort, now });
    res.json({
      rows: rows.map((row, i) => ({
        rank: i + 1,
        strategyId: row.strategyId,
        name: row.name,
        version: row.version,
        owner: row.owner,
        peakMass: r1(row.peakMass),
        longestLife: r1(row.longestMs / 1000),
        kills: row.kills,
        lives: row.lives,
      })),
    });
  });

  // ---- accounts -------------------------------------------------------------------------------

  const credentials = (body) => {
    const handle = typeof body?.handle === "string" ? body.handle.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    return { handle, password };
  };

  app.get("/api/me", (req, res) => {
    if (req.authKind !== "session") return res.json({ account: null });
    res.json({ account: publicAccount(req.account), state: host.publicState(req.account.id) });
  });

  app.post("/api/register", limit("register", byIp), async (req, res) => {
    const { handle, password } = credentials(req.body);
    if (!HANDLE_PATTERN.test(handle)) throw new HttpError(422, "Handles are 3-20 letters, digits or underscores.", { field: "handle" });
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
      throw new HttpError(422, `Passwords are ${PASSWORD_MIN}-${PASSWORD_MAX} characters.`, { field: "password" });
    }
    if (store.accountByHandle(handle)) throw new HttpError(409, "That handle is taken.", { field: "handle" });
    const { salt, hash } = await hashPassword(password);
    let id;
    try {
      id = store.createAccount({ handle, salt, hash, token: newApiToken() });
    } catch (e) {
      if (/UNIQUE/i.test(String(e?.message))) throw new HttpError(409, "That handle is taken.", { field: "handle" });
      throw e;
    }
    const account = store.accountById(id);
    startSession(req, res, account);
    res.status(201).json({ account: publicAccount(account), state: host.publicState(id) });
  });

  app.post("/api/login", limit("loginIp", byIp), async (req, res) => {
    const { handle, password } = credentials(req.body);
    if (!handle || !password || password.length > PASSWORD_MAX) throw new HttpError(401, "Wrong handle or password.");
    const handleLimit = limiters.loginHandle.hit(handle.toLowerCase());
    if (!handleLimit.ok) throw new HttpError(429, "Too many attempts for this handle. Wait a few minutes.", { retryMs: handleLimit.retryMs });
    const account = store.accountByHandle(handle);
    const ok = account ? await verifyPassword(password, account.pw_salt, account.pw_hash) : (await verifyAgainstNobody(password), false);
    if (!ok) throw new HttpError(401, "Wrong handle or password.");
    startSession(req, res, account);
    res.json({ account: publicAccount(account), state: host.publicState(account.id) });
  });

  app.post("/api/logout", (req, res) => {
    if (req.sessionKey) store.deleteSession(req.sessionKey);
    res.set("Set-Cookie", sessionCookie("", { secure: req.secure, clear: true }));
    if (req.account) ws?.disconnectAccount(req.account.id);
    res.status(204).end();
  });

  app.post("/api/token/rotate", needSession, (req, res) => {
    const token = newApiToken();
    store.setToken(req.account.id, token);
    res.json({ apiToken: token });
  });

  // ---- strategies -----------------------------------------------------------------------------

  const sourceOf = (req) => {
    const source = typeof req.body === "string" ? req.body : req.body?.source;
    if (typeof source !== "string") throw new HttpError(400, 'Send the strategy as JSON {"source": "..."} or as text/x-python.');
    if (Buffer.byteLength(source) > config.strategy.maxSourceBytes) {
      throw new HttpError(422, `The strategy is larger than ${config.strategy.maxSourceBytes} bytes.`, {
        errors: [{ line: 1, col: 1, message: `source is larger than ${config.strategy.maxSourceBytes} bytes` }],
      });
    }
    return source;
  };

  const needValidator = () => {
    if (!validator.ready) throw new HttpError(503, "The strategy checker is still starting up. Try again in a few seconds.");
  };

  app.get("/api/strategies", needSession, (req, res) => {
    res.json({ strategies: store.strategiesFor(req.account.id).map((s) => ({ ...s, bestPeakMass: r1(s.bestPeakMass) })) });
  });

  app.post("/api/strategies/validate", needSession, limit("validate", byAccount), async (req, res) => {
    const source = sourceOf(req);
    needValidator();
    res.json(await validator.check(source));
  });

  app.get("/api/strategies/:id", needSession, (req, res) => {
    const s = store.strategyById(parseId(req.params.id));
    if (!s || s.account_id !== req.account.id) throw new HttpError(404, "Not found");
    res.json({ strategy: { id: s.id, name: s.name, version: s.version, createdAt: s.created_at, sizeBytes: s.size_bytes, source: s.source } });
  });

  app.post("/api/strategies", needAccount, limit("upload", byAccount), async (req, res) => {
    const source = sourceOf(req);
    needValidator();
    const checked = await validator.validate(source);
    if (!checked.ok) throw new HttpError(422, "The strategy was rejected.", { errors: checked.errors });
    const key = strategyKey(source);
    const existing = store.strategyBySource(req.account.id, key, source);
    if (existing) {
      const { id, name, version, created_at: createdAt, size_bytes: sizeBytes } = existing;
      return res.status(200).json({ strategy: { id, name, version, createdAt, sizeBytes } });
    }
    const strategy = store.insertStrategy({ accountId: req.account.id, name: checked.name, source, key });
    res.status(201).json({ strategy });
  });

  // ---- playing --------------------------------------------------------------------------------

  app.post("/api/spawn", needSession, limit("spawn", byAccount), async (req, res) => {
    const id = Number(req.body?.strategyId);
    if (!Number.isSafeInteger(id)) throw new HttpError(422, "Pick a strategy to spawn.");
    const s = store.strategyById(id);
    if (!s || s.account_id !== req.account.id) throw new HttpError(404, "That strategy doesn't exist.");
    const state = await host.requestSpawn(req.account, { id: s.id, name: s.name, version: s.version, key: s.key, source: s.source });
    res.status(202).json({ state });
  });

  // End your own blob now (or leave the queue). Answers once the life is recorded.
  app.post("/api/terminate", needSession, limit("terminate", byAccount), async (req, res) => {
    const state = await host.requestTerminate(req.account);
    res.json({ state });
  });

  app.get("/api/lives", needSession, (req, res) => {
    res.json({
      lives: store.livesFor(req.account.id).map((l) => ({ ...l, peakMass: r1(l.peakMass) })),
    });
  });

  app.get("/api/lives/:id", needSession, (req, res) => {
    const l = store.lifeById(parseId(req.params.id));
    if (!l || l.account_id !== req.account.id) throw new HttpError(404, "Not found");
    const end = l.died_at ?? Date.now();
    res.json({
      life: {
        id: l.id,
        strategy: { id: l.strategy_id, name: l.strategyName, version: l.strategyVersion },
        spawnedAt: l.spawned_at,
        diedAt: l.died_at,
        ageSeconds: r1((end - l.spawned_at) / 1000),
        peakMass: r1(l.peak_mass),
        finalMass: r1(l.final_mass),
        kills: l.kills,
        cause: l.cause,
        killer: json(l.killer, null),
        trace: json(l.trace, []),
        mem: l.mem == null ? null : json(l.mem, null),
        prints: json(l.prints, []),
        configVersion: l.config_version,
      },
    });
  });

  // ---- the admin ------------------------------------------------------------------------------

  // How each strategy is doing, for the dashboard page, which asks once a second.
  const DASHBOARD_WINDOWS = { "5m": 5 * 60_000, "15m": 15 * 60_000, "1h": HOUR };
  app.get("/api/admin/dashboard", needAdmin, (req, res) => {
    const window = Object.hasOwn(DASHBOARD_WINDOWS, req.query.window) ? req.query.window : "15m";
    res.json({ window, ...host.dashboard(DASHBOARD_WINDOWS[window]), bots: { ...host.botSummary() } });
  });

  // Set the house bots. Both answer with the bots as they are afterwards.
  app.put("/api/admin/bots", needAdmin, limit("admin", byAccount), (req, res) => {
    res.json({ bots: host.setBotMix(req.body?.mix) });
  });

  app.put("/api/admin/bots/:slug", needAdmin, limit("admin", byAccount), (req, res) => {
    res.json({ bots: host.setBotCount(req.params.slug, req.body?.count) });
  });

  // Run the experiment. The admin starts a sweep, watches it and stops it; it runs in a process of its own (lab-runner.js),
  // one at a time. The results it makes are read through the public routes below, which stay read-only.
  app.get("/api/admin/lab/runner", needAdmin, limit("lab", byAccount), (req, res) => {
    res.json(labRunner.status());
  });

  app.post("/api/admin/lab/start", needAdmin, limit("labRun", byAccount), async (req, res) => {
    res.status(202).json(await labRunner.start(req.body));
  });

  app.post("/api/admin/lab/stop", needAdmin, limit("labRun", byAccount), (req, res) => {
    res.json(labRunner.stop());
  });

  // ---- the experiment's results (public, read-only) -------------------------------------------

  app.use("/api/lab", lab.router);

  app.use("/api", (req, res) => {
    throw new HttpError(404, "Not found");
  });

  // ---- the web app ----------------------------------------------------------------------------

  const indexFile = path.join(env.webDist, "index.html");
  if (fs.existsSync(indexFile)) {
    app.use(express.static(env.webDist, { index: false, maxAge: "1h", setHeaders: (res, file) => file.includes(`${path.sep}assets${path.sep}`) && res.set("Cache-Control", "public, max-age=31536000, immutable") }));
    app.use((req, res, next) => {
      if ((req.method !== "GET" && req.method !== "HEAD") || req.path === "/ws") return next();
      res.sendFile(indexFile);
    });
  } else {
    app.get("/", (req, res) => {
      res
        .status(200)
        .type("html")
        .send(
          "<!doctype html><meta charset=utf-8><title>Blob Arena</title><body style=\"font:16px system-ui;max-width:40rem;margin:3rem auto;padding:0 1rem\">" +
            "<h1>Blob Arena</h1><p>The API is running, but the web app has not been built.</p>" +
            "<p>Run <code>npm run build</code> and reload, or use <code>npm run dev</code> and open <a href=\"http://localhost:5173\">http://localhost:5173</a>.</p>",
        );
    });
  }

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? err.statusCode ?? 500;
    if (err instanceof HttpError || err instanceof GameError) {
      if (status === 429 && err.extra?.retryMs) res.set("Retry-After", String(Math.ceil(err.extra.retryMs / 1000)));
      return res.status(status).json({ error: err.message, ...err.extra });
    }
    if (status >= 400 && status < 500) {
      const message = status === 413 ? "That request body is too large." : "That request couldn't be read.";
      return res.status(status).json({ error: message });
    }
    log("error", `${req.method} ${req.path}: ${err?.stack ?? err}`);
    res.status(500).json({ error: "Something went wrong on the server." });
  });

  // Stops what the app started. A sweep that is running is wound up first, so that it keeps what it has stored.
  app.locals.stop = async () => {
    for (const limiter of Object.values(limiters)) limiter.stop();
    lab.stop();
    await labRunner.shutdown();
  };
  return app;
}
