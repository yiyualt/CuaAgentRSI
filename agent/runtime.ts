import { createRequire } from "node:module";
import type { AgentUpdate, RuntimeId } from "../shared/protocol.js";
import type { Approvals } from "../server/approvals.js";
import { piVersion, toolNames } from "./pi.js";
import { names } from "./01Dsh/bridge.mjs";
export interface Endpoint {
  id: string;
  model: string;
  name: string;
  baseUrl: string;
  apiKeyEnv?: string;
  contextWindow: number;
  maxTokens: number;
  deepseekThinking?: boolean;
  timeoutSec?: number;
}

export type Execute = (input: {
  sessionId: string;
  model: Endpoint;
  text: string;
  resume: boolean;
  approve: Approvals["request"];
  signal: AbortSignal;
  emit: (update: AgentUpdate) => void;
}) => Promise<void>;

const requirePackage = createRequire(import.meta.url);
const dshVersion = "0.3.0-rc.3";
function compatible() {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (
    !(
      (major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) ||
      major > 26 ||
      (major === 26 && (minor > 13 || (minor === 13 && patch >= 1)))
    )
  )
    return false;
  try {
    return ["dsh", "dsh-sdk-client", "dsh-sdk-protocol", "dsh-sandbox-local"].every(
      (name) => requirePackage("@deepseek-ai/" + name + "/package.json").version === dshVersion,
    );
  } catch {
    return false;
  }
}

export function runtime(id: RuntimeId) {
  return id === "pi"
    ? { id, version: piVersion, tools: toolNames, policyVersion: "v0", available: true }
    : { id, version: dshVersion, tools: names, policyVersion: "fe016", available: compatible() };
}
export function dshExecutor(root: string, data: string): Execute {
  return async (input) => {
    const { execute } = await import("./01Dsh/execute.mjs");
    await execute({ ...input, root, data, observe: undefined });
  };
}
