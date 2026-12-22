// A process for lock.test.js to start: it tries to take the lock on a results file, says what happened, and if it got it
// holds it for a while. Its name ends in runner.js because a holder on Linux has to look like a process of the lab.
//   node lock-runner.js <results file> <milliseconds to hold>      prints "won" or "held <pid>"
import { acquireLock, LockHeld } from "../src/lock.js";

const [file, hold] = process.argv.slice(2);
try {
  const lock = acquireLock(file, { via: "test", sweep: `from ${process.pid}` });
  console.log("won");
  setTimeout(() => {
    lock.release();
    process.exit(0);
  }, Number(hold));
} catch (e) {
  if (!(e instanceof LockHeld)) throw e;
  console.log(`held ${e.holder.pid}`);
  process.exit(0);
}
