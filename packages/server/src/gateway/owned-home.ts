import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { realPathOrOwned } from "@gram/git";
import { type ResetPlan, walkOwnedHome } from "./owned-walk.ts";

export type { Kept, ResetPlan } from "./owned-walk.ts";

/** Tests only: what each reset's plan also carries (`ResetPlan.enter`, `swap`, `failAt`). */
export const resetTesting: { plan: Partial<Pick<ResetPlan, "enter" | "swap" | "failAt">> } = {
  plan: {},
};

const WALKER = `const walk = ${walkOwnedHome.toString()};
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  try {
    walk(require("node:fs"), process, JSON.parse(input));
    process.stdout.write(JSON.stringify({ ok: true }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: String(error && error.message ? error.message : error) }));
  }
});`;

const WALK_TIMEOUT_MS = 60_000;

const walkApart = (plan: ResetPlan): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", WALKER], {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      timeout: WALK_TIMEOUT_MS,
    });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (output += chunk));
    child.once("error", reject);
    child.once("close", () => {
      let result: unknown;
      try {
        result = JSON.parse(output);
      } catch {
        result = undefined;
      }
      if (typeof result === "object" && result !== null && "ok" in result) resolve();
      else
        reject(
          new Error(
            typeof result === "object" && result !== null && "error" in result
              ? String(result.error)
              : "the reset gave no answer",
          ),
        );
    });
    child.stdin.end(JSON.stringify(plan));
  });

const resetting = new Map<string, Promise<unknown>>();

/**
 * Resets Gram's home `plan.home` in `plan.data` and its config folder as `plan` says
 * (`walkOwnedHome`), in a process of its own, since the walk moves its working folder. A link
 * standing in for either folder is removed, never followed; the config folder must not be the
 * person's own `native` one. One reset of a home at a time.
 */
export const resetOwnedHome = async (
  plan: Omit<ResetPlan, "native">,
  native: string,
): Promise<void> => {
  const key = `${plan.data}\0${plan.home}`;
  const before = resetting.get(key) ?? Promise.resolve();
  const run = before
    .catch(() => {})
    .then(async () => {
      await mkdir(plan.data, { recursive: true });
      const owned = join(plan.data, plan.home, plan.config);
      if ((await realPathOrOwned(native)) === (await realPathOrOwned(owned)))
        throw new Error("Native and owned homes coincide");
      const theirs = await stat(native).catch(() => undefined);
      await walkApart({
        ...plan,
        ...(theirs === undefined ? {} : { native: { dev: theirs.dev, ino: theirs.ino } }),
        ...resetTesting.plan,
      });
    });
  resetting.set(key, run);
  try {
    await run;
  } finally {
    if (resetting.get(key) === run) resetting.delete(key);
  }
};

/** `env` without the names `inherited` says would bring the person's own config back. */
export const envWithout = (
  env: Readonly<Record<string, string>>,
  inherited: (name: string) => boolean,
): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !inherited(name)));
