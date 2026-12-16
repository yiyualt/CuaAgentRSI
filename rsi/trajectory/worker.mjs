import { parentPort, workerData } from "node:worker_threads";
import { openStore } from "./store.mjs";

const db = openStore(workerData.home);
parentPort.on("message", ({ id, method, args }) => {
  try {
    const value = db[method](...args);
    parentPort.postMessage({ id, value });
    if (method === "close") parentPort.close();
  } catch {
    parentPort.postMessage({ id, error: true });
  }
});
