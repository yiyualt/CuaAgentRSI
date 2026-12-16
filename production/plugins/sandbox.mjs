import { pathToFileURL } from "node:url";
const { default: LocalSandbox } = await import(
  pathToFileURL(join(process.env.CUA_SOURCE, "packages/sandbox/sandbox-local/lib/index.js"))
);
import { dirname, join } from "node:path";
import { existsSync, mkdtempSync } from "node:fs";

// Keep DSH's foreground process manager. Replace only its platform sandbox profile.
export default class ReadOnlyCommands extends LocalSandbox {
  async confine(argv, policy, signal) {
    if (process.platform !== "darwin" || argv.length !== 3 || argv[0] !== "bash" || argv[1] !== "-c")
      throw new Error("命令沙箱不可用");
    const prepared = await super.confine(argv, policy, signal);
    const scratch = mkdtempSync(join(process.env.DSH_HOME, "scratch", "command-"));
    const bin = dirname(process.execPath);
    const npm = join(bin, "../lib/node_modules/npm");
    const quote = JSON.stringify;
    const parents = new Set(["/dev", "/usr"]);
    for (const leaf of [npm, process.execPath, scratch, process.cwd()]) {
      for (let parent = dirname(leaf); parent !== "/"; parent = dirname(parent)) parents.add(parent);
    }
    const metadata = [...parents].map((path) => "(literal " + quote(path) + ")").join(" ");
    const profile = `(version 1)(deny default)
      (allow process-fork)(allow process-exec (subpath "/usr/bin")(subpath "/bin")(literal ${quote(process.execPath)})(subpath ${quote(npm)}))
      (allow file-read* (subpath "/System")(subpath "/usr/lib")(subpath "/usr/share")(subpath "/bin")(subpath "/usr/bin")
        (literal "/dev/null")(literal "/dev/urandom")(literal "/dev/random")(literal ${quote(process.execPath)})
        (literal ${quote(join(bin, "npm"))})(subpath ${quote(npm)})(subpath ${quote(process.cwd())})(subpath ${quote(scratch)})
        (literal "/")(subpath "/private/preboot/Cryptexes/OS/System"))
      (allow sysctl-read)(allow file-map-executable)(allow file-read-metadata ${metadata})
      (allow file-write* (literal "/dev/null")(subpath ${quote(scratch)}))`;
    if (argv[2].startsWith("npm ") && !existsSync(join(npm, "bin/npm-cli.js"))) throw new Error("npm 不可用");
    return {
      ...prepared,
      argv: [
        "/usr/bin/sandbox-exec",
        "-p",
        profile,
        "/usr/bin/env",
        "-i",
        "PATH=" + bin + ":/bin:/usr/bin",
        "HOME=" + scratch,
        "TMPDIR=" + scratch,
        "npm_config_offline=true",
        "npm_config_update_notifier=false",
        ...argv,
      ],
    };
  }
}
