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
export const catalog = z.object({
  workspace: z.string(),
  models: z.array(z.object({ modelId: alias, name: z.string() })),
  defaultModel: alias.nullable(),
  notice: z.string().optional(),
});
export const runStatus = z.enum(["running", "stopping", "completed", "failed", "cancelled", "interrupted"]);
export type Status = z.infer<typeof runStatus>;
export const busy = (status: Status) => status === "running" || status === "stopping";
export const sessionInfo = z.object({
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
export const eventSchema = z.discriminatedUnion("type", [
  runRequest.extend({
    ...metadata,
    type: z.literal("run.started"),
    model: z.string(),
    piVersion: z.string(),
    tools: z.array(z.string()),
  }),
  z.object({ ...message, type: z.literal("text.delta") }),
  z.object({ ...message, type: z.literal("text.final") }),
  z.object({ ...tool, type: z.literal("tool.started"), path: z.string() }),
  z.object({
    ...tool,
    type: z.literal("tool.finished"),
    ok: z.boolean(),
    summary: z.string(),
    durationMs: z.number(),
  }),
  z.object({ ...metadata, type: z.literal("run.stopping") }),
  z.object({
    ...metadata,
    type: z.literal("run.finished"),
    status: runStatus.exclude(["running", "stopping"]),
    error: z.string().optional(),
  }),
]);
export type RunEvent = z.infer<typeof eventSchema>;
export type Start = Extract<RunEvent, { type: "run.started" }>;
type Payload<T> = T extends RunEvent ? Omit<T, keyof typeof metadata> : never;
export type Update = Payload<RunEvent>;
export type AgentUpdate = Exclude<Update, { type: `run.${string}` }>;
