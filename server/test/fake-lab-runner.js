// A stand-in for experiments/src/runner.js, for the tests of lab-runner.js: it speaks the same messages and does what the
// name of the sweep (or of the sweep taken up again) says, so that each way a real runner can end can be had at once.
//
//   quick     begins, says a line, and finishes
//   failing   begins, and ends with runs that failed
//   reject    refuses with a 409
//   crash     begins and then exits without a word
//   silent    never answers
//   deaf      begins, and ignores a stop and the signal that follows it, so that only a kill ends it
//   flood     begins, and says 500 lines, then waits for a stop
//   echo      begins, says what it was asked as a line, then waits for a stop
//   anything else: begins, says a line, and waits for a stop, then says it stopped
import fs from "node:fs";

const send = (message) => process.connected && process.send(message);
let request = null;

let name = null;

process.on("message", (m) => {
  if (m.type === "stop" && name !== "deaf") {
    send({ type: "done", outcome: "stopped", name, finished: 0, failed: [] });
    setTimeout(() => process.exit(0), 10);
  }
  if (m.type !== "run") return;
  request = m.request;
  name = request.name ?? request.resume;
  if (process.env.FAKE_RUNNER_PIDFILE) fs.writeFileSync(process.env.FAKE_RUNNER_PIDFILE, String(process.pid)); // so that a test can see the process gone
  const sweep = { name, resumed: request.resume !== undefined, runs: 4, generations: 1, totalGenerations: 4, procs: request.procs };
  const behave = {
    quick() {
      send({ type: "started", sweep });
      send({ type: "log", line: "run 1/4 done" });
      send({ type: "done", outcome: "finished", name, finished: 4, failed: [] });
      setTimeout(() => process.exit(0), 10);
    },
    failing() {
      send({ type: "started", sweep });
      send({ type: "done", outcome: "failed", name, finished: 3, failed: [{ runId: 4, seed: 1, killerGain: 1, meanPartnership: Infinity, message: "the worker exited (SIGKILL) before the run was done" }] });
      setTimeout(() => process.exit(1), 10);
    },
    reject() {
      send({ type: "rejected", status: 409, message: "No: that is not allowed." });
      setTimeout(() => process.exit(2), 10);
    },
    crash() {
      send({ type: "started", sweep });
      setTimeout(() => process.exit(3), 20);
    },
    silent() {},
    deaf() {
      process.on("SIGTERM", () => {});
      send({ type: "started", sweep });
    },
    flood() {
      send({ type: "started", sweep });
      for (let i = 1; i <= 500; i++) send({ type: "log", line: `line ${i}` });
    },
    echo() {
      send({ type: "started", sweep });
      send({ type: "log", line: JSON.stringify(request, (k, v) => (v === Infinity ? "never" : v)) });
      send({ type: "log", line: `execArgv ${JSON.stringify(process.execArgv)}` });
    },
  }[name];
  (behave ?? (() => {
    send({ type: "started", sweep });
    send({ type: "log", line: `playing ${name}` });
  }))();
});

process.on("disconnect", () => process.exit(0));
