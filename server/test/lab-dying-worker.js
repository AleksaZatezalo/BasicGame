import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

// A stand-in for the thread that reads the results, for a test: it dies at the first request it gets (leaving a mark
// next to the database), and answers every one after that.
const mark = `${workerData.dbPath}.died`;
parentPort.on("message", ({ id }) => {
  if (!fs.existsSync(mark)) {
    fs.writeFileSync(mark, "it did");
    process.exit(1);
  }
  parentPort.postMessage({ id, ok: true, value: JSON.stringify({ exists: false, sweeps: [] }) });
});
