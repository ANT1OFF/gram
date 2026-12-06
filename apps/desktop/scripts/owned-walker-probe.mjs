// The owned-home reset as the packaged app runs it: the walker it ships, started the way the
// server and gram-host start it (packages/server/src/gateway/owned-home.ts), on a synthetic home
// in a scratch folder. Its plan goes in on descriptor 3 as one JSON line and its answer comes back
// there. A package that can't run the walker (handed to a binary that runs no script, say) gives
// no answer, and every Antigravity and Grok Build start in it would be refused.
import { spawn } from "node:child_process";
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

/**
 * The walker the package in `appDir` ships, run by its binary as the server and gram-host run it:
 * with its RunAsNode fuse off, it runs no script it is handed, only the files it ships. Undefined
 * where this host can't run the package.
 */
export const probePackagedWalker = async ({ platform, arch, appDir, resources, product }) => {
  if (process.platform !== platform || process.arch !== arch) return undefined;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "gram-owned-walker-"));
  try {
    return await probeOwnedWalker({
      binary:
        platform === "darwin"
          ? path.join(appDir, "Contents", "MacOS", product)
          : path.join(appDir, platform === "win32" ? `${product}.exe` : "gram"),
      walker: path.join(resources, "app.asar", "out", "server", "owned-walker.js"),
      scratch,
      // A profile in the scratch folder, never the person's running app's.
      args: [
        `--user-data-dir=${path.join(scratch, "profile")}`,
        ...(platform === "linux" ? ["--ozone-platform=headless", "--no-sandbox"] : []),
      ],
      env: {
        ...(platform === "win32" ? process.env : { PATH: "/usr/bin:/bin" }),
        HOME: scratch,
        // As the server sets it for every walk; the fuse makes the binary ignore it.
        ELECTRON_RUN_AS_NODE: "1",
      },
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
};
