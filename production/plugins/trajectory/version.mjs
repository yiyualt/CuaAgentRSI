import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint } from "../../../rsi/trajectory/schema.mjs";

// Explicit sources only. Never digest the workspace, endpoint, token or .local files.
export function productVersion(root, pin, persona) {
  const hashFiles = (files) => {
    try {
      return fingerprint(files.map((path) => [path, readFileSync(join(root, path), "utf8")]));
    } catch {
      return null;
    }
  };
  const git = (...args) =>
    execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 1800,
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0" },
    }).trim();
  let commit = null,
    dirty = null;
  try {
    if (git("rev-parse", "--show-toplevel") === root) {
      commit = git("rev-parse", "HEAD");
      dirty = !!git(
        "status",
        "--porcelain",
        "--",
        "scripts",
        "production",
        "rsi",
        "dsh.lock.json",
        "package*.json",
      );
    }
  } catch {
    /* A source archive may have no Git history. */
  }
  const policies = ["workspace", "gateway", "sandbox", "guard", "computer-use", "desktop", "web-fetch"].map(
    (v) => "production/plugins/" + v + ".mjs",
  );
  const version = {
    product: {
      commit,
      dirty,
      digest: hashFiles([
        ...policies,
        "production/configs/web.mjs",
        "production/configs/models.mjs",
        "production/plugins/provider.mjs",
        "production/plugins/computer-settings.js",
        "production/plugins/package.json",
        "scripts/web.mjs",
        "scripts/computer-use.mjs",
        "package.json",
        "production/plugins/trajectory/host.mjs",
        "production/plugins/trajectory/client.js",
        "production/plugins/trajectory/events.mjs",
        "production/plugins/trajectory/version.mjs",
      ]),
    },
    harness: { source: pin.repository, commit: pin.commit },
    prompt: fingerprint(persona),
    policy: hashFiles(policies),
    skills: "disabled",
    memory: "unknown",
  };
  return { ...version, versionId: fingerprint(version) };
}

export function modelVersions(catalog) {
  return catalog.map(
    ({ id, model, maxTokens, contextWindow, deepseekThinking, includeUsage, imageInput }) => ({
      provider: "cua-" + Buffer.from(id).toString("hex"),
      modelId: /^[\w./:+-]{1,200}$/.test(model) && !model.includes("://") ? model : null,
      maxTokens,
      contextWindow,
      thinking: deepseekThinking ?? null,
      includeUsage: includeUsage === true,
      imageInput: imageInput === true,
      weights: null,
    }),
  );
}
