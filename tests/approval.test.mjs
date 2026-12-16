import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { Approvals } from "../server/approvals.js";
const preview = {
  callId: "first",
  name: "write",
  path: "sample.md",
  workspace: "example",
  stamp: null,
  before: null,
  after: "preview-only",
};
test("only one live approval, expiry, stale state and cancellation", async () => {
  const events = [];
  const approvals = new Approvals((e) => events.push(e), 100);
  assert.equal(await approvals.request({ ...preview, callId: "" }), "cancelled");
  const first = approvals.request(preview);
  const second = approvals.request({ ...preview, callId: "next" });
  await wait(1);
  assert.equal(events.length, 1);
  const id = events[0].approvalId;
  assert.equal(approvals.access("other", "allow-once").status, 404);
  assert.deepEqual(approvals.access(id).preview, preview);
  assert.equal(approvals.access(id, "reject").status, 200);
  assert.equal(approvals.access(id, "reject").status, 200);
  assert.equal(approvals.access(id, "allow-once").status, 409);
  assert.equal(await first, "reject");
  assert.equal(await second, "cancelled");
  assert.equal(events.at(-1).decision, "expired");
  assert.equal(approvals.access(events.at(-1).approvalId, "allow-once").status, 410);
  const stale = approvals.request(preview, () => {
    throw Error();
  });
  await wait(1);
  assert.equal(approvals.access(events.at(-1).approvalId, "allow-once").status, 410);
  assert.equal(await stale, "cancelled");
  assert.equal(events.at(-1).decision, "stale");
  const last = approvals.request(preview);
  await wait(1);
  approvals.close();
  assert.equal(await last, "cancelled");
  assert.ok(!JSON.stringify(events).includes(preview.after));
});
