// One sweep at a time on a results file. A sweep, from the command line or from the website, takes a lock file next to the
// results file (`<file>.lock`) before it writes anything, and removes it when it ends. The lock says who holds it, so that a
// second sweep, and the website, can tell the user instead of the two playing the same runs.
//
// The lock is made by linking a finished file into place, which fails if there already is one, so it is never seen half
// written. A lock whose process has gone is stale and is taken over. A process number can be reused (after a restart, in a
// container, it often is), so on Linux a holder must also be a process of the lab, one whose command line names runner.js or
// cli.js; elsewhere that the process is alive is all that is known. Two processes that find the same stale lock at the same
// instant could both take it; the store refuses a second writer of a run, so that costs a failed run and never a corrupt file.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const held = new Map(); // lock file -> what this process wrote into it

/** The lock file for a results file; none for a database that is not a file, or for no database. */
export const lockPath = (dbPath) => (!dbPath || dbPath === ":memory:" ? null : `${dbPath}.lock`);

/** Thrown when someone else holds the lock. `holder` is { pid, via, sweep, startedAt }; `file` is the lock file. */
export class LockHeld extends Error {
  constructor(holder, file) {
    const what = [holder.via ? `started from the ${holder.via}` : null, `process ${holder.pid}`, holder.startedAt ? `at ${holder.startedAt}` : null].filter(Boolean).join(", ");
    super(`A sweep is already running on these results${holder.sweep ? ` ("${holder.sweep}")` : ""} (${what}). Only one runs at a time: wait for it to finish, or stop it.`);
    this.name = "LockHeld";
    this.holder = holder;
    this.file = file;
  }
}

function labProcess(pid) {
  try {
    return /(?:runner|cli)\.js/.test(fs.readFileSync(`/proc/${pid}/cmdline`, "utf8"));
  } catch {
    return false; // on Linux a live process has a command line to read
  }
}

/** Whether `pid` is a running process of the lab. This process is not: it asks because it does not hold the lock itself. */
function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (e) {
    if (e.code !== "EPERM") return false; // EPERM is a process that exists and belongs to someone else
  }
  return process.platform !== "linux" || labProcess(pid);
}

const publicInfo = ({ pid, via = null, sweep = null, startedAt = null }) => ({ pid, via, sweep, startedAt });

/** Who holds the lock on this results file: { pid, via, sweep, startedAt }, or null if no sweep is running (a stale lock is not a holder). */
export function holderOf(dbPath) {
  const file = lockPath(dbPath);
  if (!file) return null;
  if (held.has(file)) return publicInfo(held.get(file));
  try {
    const info = JSON.parse(fs.readFileSync(file, "utf8"));
    return info && typeof info === "object" && alive(info.pid) ? publicInfo(info) : null;
  } catch {
    return null;
  }
}

/** Put the finished `temp` file at `file` so that it is whole the moment it exists; where links are not allowed, create `file` and write it. */
function place(temp, file, body, link) {
  try {
    link(temp, file);
  } catch (e) {
    if (e.code === "EEXIST") throw e;
    fs.writeFileSync(file, body, { flag: "wx" });
  }
}

/**
 * Take the lock on a results file for this process, writing `info` ({ via, sweep }) into it. Throws LockHeld if another
 * process holds it. Returns { release }; the lock is also released when the process exits, however it does.
 */
export function acquireLock(dbPath, info = {}, { link = fs.linkSync } = {}) {
  const file = lockPath(dbPath);
  if (!file) return { release() {} };
  if (held.has(file)) throw new LockHeld(publicInfo(held.get(file)), file);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const mine = { ...info, pid: process.pid, startedAt: new Date().toISOString(), token: randomBytes(8).toString("hex") };
  const body = JSON.stringify(mine);
  const temp = `${file}.${process.pid}.${mine.token}.tmp`;
  fs.writeFileSync(temp, body);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        place(temp, file, body, link);
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        const holder = holderOf(dbPath);
        if (holder) throw new LockHeld(holder, file);
        if (attempt > 0) throw new Error(`could not take the lock ${file}`);
        fs.rmSync(file, { force: true }); // stale: its process has gone
      }
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }

  held.set(file, mine);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    process.off("exit", release);
    held.delete(file);
    try {
      // Only a lock that is still this one: if it was taken over, it is no longer ours to remove.
      if (JSON.parse(fs.readFileSync(file, "utf8")).token === mine.token) fs.rmSync(file, { force: true });
    } catch {
      // already gone
    }
  };
  process.on("exit", release);
  return { release };
}
