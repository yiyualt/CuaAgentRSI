import { randomUUID } from "node:crypto";

export type Preview = { callId: string; name: string; path: string; workspace: string } & (
  | { command: string }
  | { before: string | null; after: string; stamp: string | null }
);
export type Choice = "allow-once" | "reject";
type Outcome = Choice | "expired" | "cancelled" | "stale";
type Identity = Pick<Preview, "callId" | "name" | "path"> & { approvalId: string };
export type ApprovalEvent = Identity &
  ({ type: "approval.requested"; expiresAt: string } | { type: "approval.resolved"; decision: Outcome });

interface Pending {
  id: string;
  preview: Preview;
  expires: number;
  verify?: () => void;
  settle: (decision: Outcome) => void;
}

export class Approvals {
  private current?: Pending;
  private history = new Map<string, Outcome>();
  private queue = Promise.resolve();
  private closed = false;
  private publish: (event: ApprovalEvent) => void;
  private ttl: number;

  constructor(publish: (event: ApprovalEvent) => void, ttl = 300_000) {
    this.publish = publish;
    this.ttl = ttl;
  }

  request(preview: Preview, verify?: () => void): Promise<Choice | "cancelled"> {
    const pending = this.queue.then(() => this.open(preview, verify));
    this.queue = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }

  private open(preview: Preview, verify?: () => void): Promise<Choice | "cancelled"> {
    if (this.closed || !preview.callId) return Promise.resolve("cancelled");
    const id = randomUUID(),
      expires = Date.now() + this.ttl;
    const identity = { approvalId: id, callId: preview.callId, name: preview.name, path: preview.path };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle("expired"), this.ttl);
      const settle = (decision: Outcome) => {
        if (this.current?.id !== id) return;
        clearTimeout(timer);
        this.current = undefined;
        try {
          this.publish({ type: "approval.resolved", ...identity, decision });
          this.history.set(id, decision);
          resolve(decision === "allow-once" || decision === "reject" ? decision : "cancelled");
        } catch (error) {
          reject(error);
        }
      };
      this.current = { id, preview, expires, settle, verify };
      try {
        this.publish({ type: "approval.requested", ...identity, expiresAt: new Date(expires).toISOString() });
      } catch (error) {
        clearTimeout(timer);
        this.current = undefined;
        reject(error);
      }
    });
  }

  // GET returns a live preview. POST atomically persists the first valid choice.
  access(id: string, decision?: Choice) {
    const item = this.current;
    if (item?.id === id) {
      if (Date.now() >= item.expires) item.settle("expired");
      else {
        try {
          item.verify?.();
        } catch {
          item.settle("stale");
          return { status: 410 };
        }
        if (!decision) return { status: 200, preview: item.preview };
        item.settle(decision);
        return { status: 200, decision };
      }
    }
    const prior = this.history.get(id);
    if (!prior) return { status: 404 };
    if (this.closed || !decision || (prior !== "allow-once" && prior !== "reject")) return { status: 410 };
    return prior === decision ? { status: 200, decision } : { status: 409 };
  }

  close() {
    this.closed = true;
    this.current?.settle("cancelled");
  }
}
