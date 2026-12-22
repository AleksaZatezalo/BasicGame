import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const KEY_LENGTH = 64;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export const SESSION_COOKIE = "sid";
export const SESSION_DAYS = 30;

export const HANDLE_PATTERN = /^[A-Za-z0-9_]{3,20}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LENGTH, SCRYPT);
  return { salt, hash };
}

export async function verifyPassword(password, salt, hash) {
  const candidate = await scryptAsync(password, salt, KEY_LENGTH, SCRYPT);
  return candidate.length === hash.length && timingSafeEqual(candidate, hash);
}

// Burn the same time whether or not the handle exists, so login doesn't reveal who has an account.
const DUMMY = { salt: randomBytes(16), hash: randomBytes(KEY_LENGTH) };
export const verifyAgainstNobody = (password) => verifyPassword(password, DUMMY.salt, DUMMY.hash);

export const newApiToken = () => `ba_${randomBytes(24).toString("hex")}`;
export const newSessionId = () => randomBytes(32).toString("base64url");
// Sessions are stored hashed, so a copy of the database can't be used to log in.
export const sessionKey = (sid) => createHash("sha256").update(sid).digest("hex");

export function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    if (name && !(name in out)) {
      try {
        out[name] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        // a malformed cookie is ignored
      }
    }
  }
  return out;
}

export function sessionCookie(sid, { secure, clear = false } = {}) {
  const maxAge = clear ? 0 : SESSION_DAYS * 24 * 3600;
  return `${SESSION_COOKIE}=${clear ? "" : sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function bearerToken(header = "") {
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  return m ? m[1] : null;
}

/** True when a request that carries cookies comes from this site (or isn't a browser at all). */
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * The client's address. Behind `hops` reverse proxies the socket belongs to the nearest proxy, and
 * each proxy appended the address it received the request from to X-Forwarded-For (read from the
 * right, like Express does for `trust proxy = hops`).
 */
export function clientIp(req, hops = 0) {
  const socketIp = req.socket?.remoteAddress ?? "?";
  if (!hops) return socketIp;
  const forwarded = String(req.headers["x-forwarded-for"] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const chain = [socketIp, ...forwarded.reverse()];
  return chain[Math.min(hops, chain.length - 1)];
}
