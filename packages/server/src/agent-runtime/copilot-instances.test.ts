import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it } from "vitest";

import { copilotPlatform, installedCopilotRuntime } from "./copilot-runtime.ts";
import { makeRuntimeStore, runtimeRoot } from "./store.ts";

const CHILD = join(import.meta.dirname, "copilot-instance.testing.ts");
const children: Array<ChildProcess> = [];
let dataDir = "";

afterEach(() => {
  for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
  rmSync(dataDir, { recursive: true, force: true });
});

/** Another Gram instance on `dataDir` (`copilot-instance.testing.ts`), and the lines it prints. */
const instance = (mode: "ensure" | "session", env: Record<string, string> = {}) => {
  const child = spawn(process.execPath, [CHILD, mode, dataDir], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...env },
  });
  children.push(child);
  const lines: Array<string> = [];
  const waiters: Array<() => void> = [];
  child.stdout.on("data", (bytes: Buffer) => {
    lines.push(
      ...bytes
        .toString("utf8")
        .split("\n")
        .filter((line) => line !== ""),
    );
    for (const wake of waiters.splice(0)) wake();
  });
  const exited = new Promise<number | null>((ended) => child.once("exit", (code) => ended(code)));
  const line = (prefix: string) =>
    new Promise<string>((resolve, reject) => {
      const look = () => {
        const found = lines.find((each) => each.startsWith(prefix));
        if (found !== undefined) return resolve(found.slice(prefix.length).trim());
        if (child.exitCode !== null)
          return reject(new Error(`ended without "${prefix}": ${lines.join(" | ")}`));
        waiters.push(look);
      };
      void exited.then(() => waiters.push(look) && look());
      look();
    });
  return { child, exited, line };
};

const store = () => makeRuntimeStore(runtimeRoot(dataDir), "copilot");
const selected = () => Effect.runPromise(installedCopilotRuntime(store()));
const fetches = () =>
  existsSync(join(dataDir, "fetches.log"))
    ? readFileSync(join(dataDir, "fetches.log"), "utf8").trim().split("\n").length
    : 0;
const trees = () =>
  readdirSync(store().versionsDir).flatMap((id) =>
    readdirSync(store().versionDir(id)).map((tree) => join(store().versionDir(id), tree)),
  );
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const treeOf = (exe: string) => join(exe, "../../..");

describe.skipIf(process.platform === "win32" || copilotPlatform() === undefined)(
  "Copilot's runtime across Gram instances on one store",
  () => {
    it("installs once when three instances ask at once, and all start the same runtime", async () => {
      dataDir = mkdtempSync(join(tmpdir(), "gram-copilot-instances-"));
      const all = [instance("ensure"), instance("ensure"), instance("ensure")];
      const exes = await Promise.all(all.map((each) => each.line("exe")));
      expect(new Set(exes).size).toBe(1);
      expect(existsSync(exes[0]!)).toBe(true);
      expect(fetches()).toBe(1);
      expect(await selected()).toBe(exes[0]);
    });

    for (const step of ["fetch", "smoke"] as const)
      it(`leaves the next instance a whole runtime when one is killed mid-install (${step})`, async () => {
        dataDir = mkdtempSync(join(tmpdir(), "gram-copilot-instances-"));
        const killed = instance("ensure", { FAKE_HOLD: step });
        await killed.line("holding");
        killed.child.kill("SIGKILL");
        await killed.exited;
        const next = instance("ensure");
        const exe = await next.line("exe");
        expect(await selected()).toBe(exe);
        expect(trees()).toEqual([treeOf(exe)]);
        expect(readdirSync(store().stagingDir)).toEqual([]);
      });

    it("never prunes the runtime a session in another instance runs, and prunes it once it ends", async () => {
      dataDir = mkdtempSync(join(tmpdir(), "gram-copilot-instances-"));
      const first = await instance("ensure").line("exe");
      const session = instance("session");
      const runtimePid = Number(await session.line("running"));
      expect(alive(runtimePid)).toBe(true);

      writeFileSync(join(treeOf(first), "builtin/skill.md"), "damaged");
      const second = await instance("ensure").line("exe");
      expect(second).not.toBe(first);
      expect(existsSync(first)).toBe(true);
      expect(alive(runtimePid)).toBe(true);

      session.child.stdin.end();
      await session.line("closed");
      await session.exited;
      expect(alive(runtimePid)).toBe(false);

      writeFileSync(join(treeOf(second), "builtin/skill.md"), "damaged");
      const third = await instance("ensure").line("exe");
      expect(trees()).toEqual([treeOf(third)]);
      expect(existsSync(first)).toBe(false);
    });
  },
);
