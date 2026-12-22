import { parentPort, workerData } from "node:worker_threads";
import { LabReader, UNREADABLE } from "./lab-reader.js";

// The thread that reads the results (see LabReader). It gets {id, op, args} and answers {id, ok, value} or
// {id, ok: false, status, message}; {log: [level, message]} is for the server's log. The value is the JSON text of the
// answer, so that the thread that has the arena in it has nothing to do with it but send it on.
const reader = new LabReader({ ...workerData, log: (level, message) => parentPort.postMessage({ log: [level, message] }) });
const OPERATIONS = new Set(["sweeps", "sweep", "progress", "cell"]);

parentPort.on("message", ({ id, op, args }) => {
  if (!OPERATIONS.has(op)) {
    parentPort.postMessage({ id, ok: false, status: 500, message: UNREADABLE });
    return;
  }
  try {
    parentPort.postMessage({ id, ok: true, value: JSON.stringify(reader[op](...args)) });
  } catch (e) {
    parentPort.postMessage({ id, ok: false, status: e.status ?? 503, message: e.status ? e.message : UNREADABLE });
  }
});
