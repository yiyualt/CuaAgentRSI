import { execFileSync } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { root, source } from "./source.mjs";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const name = "@deepseek-ai/dsh-cua-macos";
const team = "NAN929V4UM";

// The source provider builds an ad-hoc Dev app unless given a helperPath.
// Only use the signed release payload. All JS still comes from the pinned checkout.
export function releaseHelper(
  packageDir = join(root, "node_modules", name),
  providerDir = join(source, "packages/computer-use/cua-macos"),
  arch = process.arch,
) {
  if (!["arm64", "x64"].includes(arch)) throw Error("不支持的处理器架构");
  const version = read(join(root, "package.json")).optionalDependencies[name];
  const provider = read(join(providerDir, "package.json"));
  const installed = read(join(packageDir, "package.json"));
  const release = read(join(packageDir, "cua-helper.json"));
  if (
    [provider, installed].some((pkg) => pkg.name !== name || pkg.version !== version) ||
    release.version !== version ||
    release.teamId !== team
  )
    throw Error("DSH 辅助程序与锁定的提供方不匹配");

  const directory = join(packageDir, "native/bin/darwin-" + arch);
  const { bundle } = read(join(directory, "current.json"));
  if (
    typeof bundle !== "string" ||
    !/^[a-f0-9]{64}$/.test(bundle) ||
    release.applications.find((entry) => entry.architecture === arch)?.bundle !== bundle
  )
    throw Error("DSH 辅助程序清单无效");
  const app = join(directory, bundle, "DSH Computer Use.app");
  const executable = join(app, "Contents/MacOS/dsh-cua-native");
  if (realpathSync(executable) !== executable) throw Error("DSH 辅助程序路径无效");
  accessSync(executable, constants.X_OK);
  execFileSync(
    "/usr/bin/codesign",
    [
      "--verify",
      "--strict",
      "--deep",
      '-R=anchor apple generic and identifier "com.deepseek.harness.computer-use" and certificate leaf[subject.OU] = "' +
        team +
        '"',
      app,
    ],
    { stdio: "ignore", timeout: 10000 },
  );
  return executable;
}
