import { z } from "zod";

// No dynamic compilation under the Web client's content security policy.
z.config({ jitless: true });

export const id = z.uuid();
export const alias = z.string().regex(/^[a-zA-Z0-9][\w.-]{0,79}$/);
export const runRequest = z.strictObject({
  requestId: id,
  modelId: alias,
  text: z.string().trim().min(1).max(32000),
});
export const cursor = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative());
export const runtimeId = z.enum(["pi", "dsh"]);
export type RuntimeId = z.infer<typeof runtimeId>;
export const choice = z.strictObject({ decision: z.enum(["allow-once", "reject"]) });
const previewInfo = { callId: z.string(), name: z.string(), path: z.string(), workspace: z.string() };
export const preview = z.union([
  z.object({ ...previewInfo, command: z.string() }),
  z.object({
    ...previewInfo,
    before: z.string().nullable(),
    after: z.string(),
    stamp: z.string().nullable(),
  }),
]);
export const catalog = z.object({
  defaultRuntime: runtimeId.default("pi"),
  workspace: z.string(),
  models: z.array(
    z.object({
      modelId: alias,
      name: z.string(),
      transport: z.enum(["local", "https", "http", "unknown"]).default("unknown"),
    }),
  ),
  defaultModel: alias.nullable(),
  notice: z.string().optional(),
});
export const runStatus = z.enum(["running", "stopping", "completed", "failed", "cancelled", "interrupted"]);
export type Status = z.infer<typeof runStatus>;
export const busy = (status: Status) => status === "running" || status === "stopping";
export const sessionInfo = z.object({
  runtime: runtimeId.default("pi"),
  sessionId: id,
  title: z.string(),
  updatedAt: z.string(),
  modelId: alias.nullable(),
  activeRunId: id.nullable(),
});
export const sessionDetail = sessionInfo.extend({
  runs: z.array(z.object({ runId: id, status: runStatus })),
});
export const createdRun = z.object({ runId: id });
export const abortResponse = z.object({ status: runStatus });
export const apiError = z.object({ code: z.string(), message: z.string() });
export type Catalog = z.infer<typeof catalog>;
export type SessionInfo = z.infer<typeof sessionInfo>;
export type RunRequest = z.infer<typeof runRequest>;

const metadata = { runId: id, sessionId: id, seq: z.int().positive(), at: z.string() };
const message = { ...metadata, messageId: z.string(), text: z.string() };
const tool = { ...metadata, callId: z.string(), name: z.string() };
const approval = { ...tool, approvalId: id, path: z.string() };
const currentEvent = z.discriminatedUnion("type", [
  runRequest.extend({
    ...metadata,
    type: z.literal("run.started"),
    model: z.string(),
    schemaVersion: z.literal(2),
    runtime: z.object({ id: runtimeId, version: z.string() }),
    policyVersion: z.string(),
    tools: z.array(z.string()),
  }),
  z.object({ ...message, type: z.literal("text.delta") }),
  z.object({ ...message, type: z.literal("text.final") }),
  z.object({ ...tool, type: z.literal("tool.requested") }),
  z.object({ ...approval, type: z.literal("approval.requested"), expiresAt: z.string() }),
  z.object({
    ...approval,
    type: z.literal("approval.resolved"),
    decision: z.enum(["allow-once", "reject", "expired", "cancelled", "stale"]),
  }),
  z.object({ ...tool, type: z.literal("tool.started"), path: z.string() }),
  z.object({
    ...tool,
    type: z.literal("tool.finished"),
    ok: z.boolean(),
    summary: z.string(),
    durationMs: z.number(),
    exitCode: z.int().nullable().optional(),
  }),
  z.object({ ...metadata, type: z.literal("run.stopping") }),
  z.object({
    ...metadata,
    type: z.literal("run.finished"),
    status: runStatus.exclude(["running", "stopping"]),
    error: z.string().optional(),
  }),
]);
export const eventSchema = z.preprocess((raw) => {
  if (
    !raw ||
    typeof raw !== "object" ||
    !("type" in raw) ||
    raw.type !== "run.started" ||
    !("piVersion" in raw) ||
    "runtime" in raw ||
    "schemaVersion" in raw
  )
    return raw;
  const { piVersion, ...rest } = raw;
  return { ...rest, schemaVersion: 2, runtime: { id: "pi", version: piVersion }, policyVersion: "v0" };
}, currentEvent);
export type RunEvent = z.infer<typeof eventSchema>;
export type Start = Extract<RunEvent, { type: "run.started" }>;
type Payload<T> = T extends RunEvent ? Omit<T, keyof typeof metadata> : never;
export type Update = Payload<RunEvent>;
export type AgentUpdate = Exclude<Update, { type: `run.${string}` }>;
