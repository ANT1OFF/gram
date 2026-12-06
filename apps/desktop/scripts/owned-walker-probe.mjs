// The owned-home reset as the packaged app runs it: the walker it ships, started the way the
// server and gram-host start it (packages/server/src/gateway/owned-home.ts), on a synthetic home
// in a scratch folder. Its plan goes in on descriptor 3 as one JSON line and its answer comes back
// there. A package that can't run the walker (handed to a binary that runs no script, say) gives
// no answer, and every Antigravity and Grok Build start in it would be refused.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const readIn = (folder, name) => {
  try {
    return fs.readFileSync(path.join(folder, name), "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Resets a synthetic home in `scratch` with `binary` running `walker`, and says whether the walk
 * answered and did what its plan says: a planted file swept, a kept one kept, a file written.
 */
export const probeOwnedWalker = ({ binary, walker, scratch, args = [], env, timeoutMs = 60_000 }) =>
  new Promise((done) => {
    const data = path.join(scratch, "data");
    const config = path.join(data, "walk-home", ".cfg");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, "planted.json"), "{}\n");
    fs.writeFileSync(path.join(config, "kept.json"), "kept\n");
    const plan = {
      data,
      home: "walk-home",
      config: ".cfg",
      sweep: { in: "config", kept: { "kept.json": "file" } },
      files: [{ rel: "settings.json", content: "written\n" }],
    };
    const child = spawn(binary, [walker, ...args], {
      stdio: ["ignore", "ignore", "pipe", "pipe"],
      env,
      windowsHide: true,
    });
    let answer = "";
    let errors = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => (errors += chunk));
    const channel = child.stdio[3];
    channel.setEncoding("utf8");
    channel.on("data", (chunk) => (answer += chunk));
    channel.on("error", () => {});
    child.once("error", (error) => {
      clearTimeout(timer);
      done({ ok: false, detail: `didn't start: ${error.message}` });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      const line = answer.split("\n")[0] ?? "";
      const did =
        readIn(config, "planted.json") === undefined &&
        readIn(config, "kept.json") === "kept\n" &&
        readIn(config, "settings.json") === "written\n";
      done(
        line === '{"ok":true}' && did
          ? { ok: true, detail: "answered and reset the home" }
          : {
              ok: false,
              detail:
                line === ""
                  ? `no answer (${signal ?? `code ${code}`}): ${errors.trim().slice(-400)}`
                  : `${line}${did ? "" : ", and the home isn't as its plan says"}`,
            },
      );
    });
    channel.write(`${JSON.stringify(plan)}\n`);
  });

// The switch every walker launch carries (OWNED_WALKER_FLAG in packages/server/src/host/launch-args.ts).
const WALKER_FLAG = "--gram-owned-walker";
const WINDOWS_NEEDS = ["SystemRoot", "windir", "ComSpec", "PATHEXT", "PATH", "Path", "TEMP", "TMP"];

/**
 * An environment whose every folder of state is under `scratch`: a launch of the package that went
 * astray and started the app finds only scratch, never the person's data folder or home.
 */
const scratchEnv = (platform, scratch) => ({
  ...(platform === "win32"
    ? Object.fromEntries(
        WINDOWS_NEEDS.flatMap((name) =>
          process.env[name] === undefined ? [] : [[name, process.env[name]]],
        ),
      )
    : { PATH: "/usr/bin:/bin" }),
  HOME: scratch,
  USERPROFILE: scratch,
  APPDATA: scratch,
  LOCALAPPDATA: scratch,
  XDG_CONFIG_HOME: scratch,
  XDG_DATA_HOME: scratch,
  XDG_STATE_HOME: scratch,
  XDG_CACHE_HOME: scratch,
  GRAM_DATA_DIR: path.join(scratch, "gram-data"),
  // As the server sets it for every walk; the fuse makes the binary ignore it.
  ELECTRON_RUN_AS_NODE: "1",
});

const launchOf = ({ platform, appDir, resources, product }, scratch) => ({
  binary:
    platform === "darwin"
      ? path.join(appDir, "Contents", "MacOS", product)
      : path.join(appDir, platform === "win32" ? `${product}.exe` : "gram"),
  walker: path.join(resources, "app.asar", "out", "server", "owned-walker.js"),
  switches: [
    WALKER_FLAG,
    // A profile in the scratch folder, never the person's running app's.
    `--user-data-dir=${path.join(scratch, "profile")}`,
    ...(platform === "linux" ? ["--ozone-platform=headless", "--no-sandbox"] : []),
  ],
  env: scratchEnv(platform, scratch),
});

/**
 * The walker the package in `appDir` ships, run by its binary as the server and gram-host run it:
 * with its RunAsNode fuse off, it runs no script it is handed, only the files it ships. Undefined
 * where this host can't run the package.
 */
export const probePackagedWalker = async (pkg) => {
  if (process.platform !== pkg.platform || process.arch !== pkg.arch) return undefined;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "gram-owned-walker-"));
  try {
    const launch = launchOf(pkg, scratch);
    return await probeOwnedWalker({
      binary: launch.binary,
      walker: launch.walker,
      scratch,
      args: launch.switches,
      env: launch.env,
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};

/**
 * Launched for the walker on any other path (none, or a foreign `owned-walker.js`), the package
 * ends at once and starts no app: no data folder made, no database opened. Undefined where this
 * host can't run the package.
 */
export const probeWalkerRefusals = (pkg, timeoutMs = 20_000) => {
  if (process.platform !== pkg.platform || process.arch !== pkg.arch) return undefined;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "gram-owned-walker-refused-"));
  try {
    const launch = launchOf(pkg, scratch);
    const foreign = path.join(scratch, "owned-walker.js");
    fs.writeFileSync(foreign, "");
    const ran = [];
    for (const first of ["", foreign]) {
      const began = Date.now();
      const done = spawnSync(launch.binary, [first, ...launch.switches], {
        env: launch.env,
        stdio: "ignore",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        windowsHide: true,
      });
      const opened = fs.existsSync(launch.env.GRAM_DATA_DIR);
      if (done.status === 0 || done.signal !== null || opened)
        ran.push(
          `${first === "" ? "an empty path" : "a foreign walker"}: ${done.signal ?? `code ${done.status}`} after ${Date.now() - began} ms${opened ? ", and it made a data folder" : ""}`,
        );
    }
    return ran.length === 0
      ? { ok: true, detail: "an empty or foreign walker path ends at once" }
      : { ok: false, detail: ran.join("; ") };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};
