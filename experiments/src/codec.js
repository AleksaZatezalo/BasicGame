import { createHash } from "node:crypto";

// Text forms of values that are stored or compared: JSON that is the same for equal values, and a hash of it.

const SORTED = (v) =>
  Array.isArray(v)
    ? v.map(SORTED)
    : v && typeof v === "object"
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, SORTED(v[k])]))
      : typeof v === "number" && !Number.isFinite(v)
        ? String(v)
        : v;

/** JSON with sorted keys, so that equal values always give the same text; Infinity is written as "Infinity". */
export const canonical = (value) => JSON.stringify(SORTED(value));

/** The inverse of canonical(), for what the database holds. */
export const decode = (text) => JSON.parse(text, (_, v) => (v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v === "NaN" ? NaN : v));

export const hashOf = (value) => createHash("sha256").update(typeof value === "string" ? value : canonical(value)).digest("hex");

