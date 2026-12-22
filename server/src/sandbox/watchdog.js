// A thread inside the sandbox process. When a strategy call runs past its limit it raises
// Pyodide's interrupt flag, which makes the interpreter throw KeyboardInterrupt.
//
// The main thread publishes an odd sequence number when a call starts and an even one when it
// ends. Python itself can't swallow the interrupt: KeyboardInterrupt is not reachable from a
// strategy, and a bare `except:` is rejected at upload.
import { workerData } from "node:worker_threads";

const ctl = new Int32Array(workerData.sab); // [0] interrupt flag, [1] sequence, [2] limit in ms
const SEQ = 1;
const LIMIT = 2;
const SIGINT = 2;

for (;;) {
  let seq = Atomics.load(ctl, SEQ);
  while ((seq & 1) === 0) {
    Atomics.wait(ctl, SEQ, seq);
    seq = Atomics.load(ctl, SEQ);
  }
  const limit = Atomics.load(ctl, LIMIT);
  if (Atomics.wait(ctl, SEQ, seq, limit) === "timed-out") {
    // Same call is still running. Keep interrupting until it ends, in case it catches one.
    while (Atomics.load(ctl, SEQ) === seq) {
      Atomics.store(ctl, 0, SIGINT);
      Atomics.wait(ctl, SEQ, seq, 5);
    }
  }
}
