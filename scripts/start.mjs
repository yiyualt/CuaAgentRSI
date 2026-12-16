import { lock, prepare } from "./source.mjs";
import { web } from "./web.mjs";
const abort = new AbortController();
for (const event of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(event, () => abort.abort());
let release;
try {
  release = lock();
  const sync = process.argv[2] === "--sync";
  const pin = await prepare(sync, abort.signal);
  if (!sync) await web(pin, abort.signal);
} catch (error) {
  if (!abort.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  release?.();
}
