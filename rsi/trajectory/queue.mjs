import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";

// SQLite, including lock waits and aggregation, runs outside the Agent thread.
export function writer(home, capacity = 2048) {
  const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
    workerData: { home },
    execArgv: [],
    env: {},
  });
  let nextId = 0,
    failed = false,
    closed = false,
    scheduled = false,
    queued = [],
    inFlight = 0;
  const pending = new Map();
  function fail() {
    failed = true;
    queued = [];
    for (const p of pending.values()) p.reject(Error("Trajectory storage unavailable"));
    pending.clear();
  }
  worker.on("error", fail);
  worker.on("exit", () => {
    if (!closed || pending.size) fail();
  });
  worker.on("message", ({ id, value, error }) => {
    const job = pending.get(id);
    if (!job) return;
    if (error) {
      fail();
      return;
    }
    pending.delete(id);
    job.resolve(value);
  });
  function send(method, ...args) {
    if (failed || closed) return Promise.reject(Error("Trajectory storage unavailable"));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, method, args });
    });
  }
  function flush() {
    scheduled = false;
    if (!queued.length || failed) return;
    const batch = queued;
    queued = [];
    inFlight += batch.length;
    send("write", batch).then(() => {
      inFlight -= batch.length;
    }, fail);
  }
  function enqueue(item) {
    if (failed || closed) return;
    if (queued.length + inFlight >= capacity) {
      fail();
      return;
    }
    queued.push(item);
    if (!scheduled) {
      scheduled = true;
      setImmediate(flush);
    }
  }
  function query(method, ...args) {
    flush();
    return send(method, ...args);
  }
  async function close() {
    if (!closed) {
      const closing = query("close").catch(() => {});
      closed = true;
      await Promise.race([closing, delay(1000, undefined, { ref: false })]);
      await worker.terminate();
    }
  }
  return {
    query,
    enqueue,
    fail,
    close,
    get failed() {
      return failed;
    },
  };
}
