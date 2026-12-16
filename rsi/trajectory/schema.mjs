import { createHash } from "node:crypto";

export const schemaVersion = 1;
export const abnormalStates = ["blocked", "error", "max-tokens", "interrupted", "unknown"];
export const states = ["running", "completed", "aborted", ...abnormalStates];
export const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const count = (n) => Number.isSafeInteger(n) && n >= 0;

// Inputs are disjoint in DSH. Reasoning is already included in output.
export function usageOf(raw) {
  if (!raw) return { reason: "missing" };
  const {
    inputTokens: i,
    outputTokens: o,
    cacheReadTokens: r,
    cacheWriteTokens: w,
    totalTokens: t,
    reasoningTokens: q,
  } = raw;
  const invalid = { reason: "invalid" };
  if (![i, o].every(count) || [r, w, t, q].some((v) => v !== undefined && !count(v)) || q > o) return invalid;
  const min = i + o + (r ?? 0) + (w ?? 0);
  if (!count(min) || (t !== undefined && (min > t || (r !== undefined && w !== undefined && t !== min))))
    return invalid;
  const total = t ?? (r !== undefined && w !== undefined ? min : null);
  // Some adapters emit an all-zero object even when the endpoint omitted usage.
  if (total === 0) return { reason: "unverified-zero" };
  return {
    input: total === null ? null : total - o,
    uncached: i,
    output: o,
    cacheRead: r ?? null,
    cacheWrite: w ?? null,
    reasoning: q ?? null,
    total,
    reason: total === null ? "incomplete" : null,
  };
}

export function attemptUsage(message, stream) {
  if (!message) return usageOf(stream);
  const reported = usageOf(message);
  if (!stream) return reported;
  const other = usageOf(stream);
  if (other.reason === "invalid" || reported.reason === "invalid") return { reason: "invalid" };
  if (
    Object.keys(reported).some(
      (k) => k !== "reason" && count(reported[k]) && count(other[k]) && reported[k] !== other[k],
    ) ||
    (reported.reason === "unverified-zero") !== (other.reason === "unverified-zero")
  )
    return { reason: "conflict" };
  return reported;
}

export function totalUsage(attempts) {
  const known = attempts.filter((a) => count(a.usage.total));
  const result = { known: known.length, attempts: attempts.length };
  for (const key of ["total", "input", "uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) {
    const values = known.map((a) => a.usage[key]);
    const sum = values.reduce((sum, v) => sum + (v ?? 0), 0);
    result[key] = values.length && values.every(count) && count(sum) ? sum : null;
  }
  result.complete = known.length === attempts.length && count(result.total);
  return result;
}
