// A stand-in for lab-worker.js that answers every question after a moment, with how many it has been asked, so that a test can
// have a question on its way while the server changes what it believes of the file.
import { parentPort } from "node:worker_threads";

let asked = 0;
parentPort.on("message", ({ id }) => {
  const n = asked++;
  setTimeout(() => parentPort.postMessage({ id, ok: true, result: { available: true, sweeps: [], n } }), 150);
});
