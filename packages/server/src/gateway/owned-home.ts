import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { realPathOrOwned } from "@gram/git";
import { APP_EXECUTABLE_ENV, hostSwitches, OWNED_WALKER_FLAG } from "../host/launch-args.ts";
import { ResetFailure, type ResetPlan } from "./owned-walk.ts";

export type { Kept, ResetPlan } from "./owned-walk.ts";

interface WalkerCommand {
  readonly file: string;
  readonly args: ReadonlyArray<string>;
}

/**
 * Tests only: what each reset's plan also carries (`ResetPlan.enter`, `swap`, `failAt`), and a
 * walker to start in place of the real one.
 */
export const resetTesting: {
  plan: Partial<Pick<ResetPlan, "enter" | "swap" | "failAt">>;
  command?: WalkerCommand | undefined;
} = { plan: {} };

/**
 * The walker's entry (`owned-walker.ts`): its TypeScript source under the tests, the
 * `owned-walker.js` bundle beside the server's own in a build, which the packaged app runs as one
 * of the files it ships. Never a script from anywhere else, and never one handed over as text: the
 * packaged app runs neither. The walker takes one plan as a JSON line on descriptor 3, answers
 * there with `{"ok":true}` or `{"error":…}` as one line, and ends by itself, as Electron's main
 * process, which runs it in the package, never would. Each walk gets a throwaway profile
 * (`--user-data-dir`), removed once it ends, which also stands in for every folder that holds
 * state in its environment (`walkerEnv`), so the walk never touches the running app's.
 */
export const walkerEntry = (): string =>
  import.meta.url.endsWith(".ts")
    ? fileURLToPath(new URL("./owned-walker.ts", import.meta.url))
    : typeof __dirname === "string"
      ? join(__dirname, "owned-walker.js")
      : fileURLToPath(new URL("./owned-walker.js", import.meta.url));

/**
 * How the walker starts: on the walker's entry, with this process's own runtime, or under Electron
 * the app's own executable as the desktop app names it (`APP_EXECUTABLE_ENV`), since the server's
 * utility process runs as a helper that starts nothing. With its RunAsNode fuse on (unpackaged)
 * that is Node; packaged, the app runs the entry as a file it ships (apps/desktop/src/main/entry.ts).
 */
export const walkerCommand = (
  env: NodeJS.ProcessEnv = process.env,
  electron: boolean = process.versions["electron"] !== undefined,
): WalkerCommand => {
  const app = electron ? env[APP_EXECUTABLE_ENV] : undefined;
  return {
    file: app === undefined || app === "" ? process.execPath : app,
    args: [walkerEntry(), OWNED_WALKER_FLAG, ...hostSwitches()],
  };
};

const CARRIED_TO_WALKER = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
]);

/**
 * The walker's environment, its throwaway `profile` standing in for every folder that holds state:
 * Gram's data folder, the home folder and the platform's config folders. Nothing else is carried
 * but what starting a process needs, so a launch that went astray and started the app finds only
 * the throwaway folder.
 */
export const walkerEnv = (
  profile: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && CARRIED_TO_WALKER.has(entry[0].toUpperCase()),
    ),
  ),
  GRAM_DATA_DIR: profile,
  HOME: profile,
  USERPROFILE: profile,
  APPDATA: profile,
  LOCALAPPDATA: profile,
  XDG_CONFIG_HOME: profile,
  XDG_DATA_HOME: profile,
  XDG_STATE_HOME: profile,
  XDG_CACHE_HOME: profile,
  ELECTRON_RUN_AS_NODE: "1",
});

const WALK_TIMEOUT_MS = 60_000;

const walkAnswer = (
  output: string,
  ended: { readonly code: number | null; readonly signal: NodeJS.Signals | null },
  timedOut: boolean,
): Error | undefined => {
  let result: unknown;
  try {
    result = JSON.parse(output.split("\n")[0] ?? "");
  } catch {
    result = undefined;
  }
  if (typeof result === "object" && result !== null) {
    if ("ok" in result && result.ok === true) return undefined;
    if ("error" in result) return ResetFailure.from(result.error);
  }
  return timedOut
    ? new ResetFailure("Wait for reset process", { code: "ETIMEDOUT" })
    : new ResetFailure("the reset gave no answer: its process ended", {
        code: ended.signal ? "EINTR" : "EPIPE",
      });
};

const walkInProcess = (
  plan: ResetPlan,
  command: WalkerCommand,
  env: Record<string, string>,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(command.file, [...command.args], {
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      env,
      windowsHide: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, WALK_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(new ResetFailure("Start reset process", error));
    });
    const piped: unknown = child.stdio[3];
    if (!(piped instanceof Duplex)) {
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(new ResetFailure("Open reset channel"));
      return;
    }
    let output = "";
    piped.setEncoding("utf8");
    piped.on("data", (chunk: string) => (output += chunk));
    piped.on("error", () => {});
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      const failed = walkAnswer(output, { code, signal }, timedOut);
      if (failed === undefined) resolve();
      else reject(failed);
    });
    piped.write(`${JSON.stringify({ ...plan, deadline: Date.now() + WALK_TIMEOUT_MS })}\n`);
  });

const walkApart = async (plan: ResetPlan, command: WalkerCommand): Promise<void> => {
  const profile = await mkdtemp(join(tmpdir(), "gram-owned-walker-"));
  try {
    await walkInProcess(
      plan,
      { file: command.file, args: [...command.args, `--user-data-dir=${profile}`] },
      walkerEnv(profile),
    );
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
};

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
        throw new ResetFailure("Verify reset folder");
      const theirs = await stat(native).catch(() => undefined);
      await walkApart(
        {
          ...plan,
          ...(theirs === undefined ? {} : { native: { dev: theirs.dev, ino: theirs.ino } }),
          ...resetTesting.plan,
        },
        resetTesting.command ?? walkerCommand(),
      );
    });
  resetting.set(key, run);
  try {
    await run;
  } finally {
    if (resetting.get(key) === run) resetting.delete(key);
  }
};

/**
 * The packaged smoke's reset (`GRAM_SMOKE`): a home in the smoke's own data folder `dataDir`,
 * reset from this process as it runs packaged, as each Antigravity and Grok Build start resets.
 */
export const smokeOwnedReset = (dataDir: string): Promise<void> => {
  const data = join(dataDir, "owned-reset-smoke");
  return resetOwnedHome(
    { data, home: "home", config: ".config", files: [{ rel: "settings.json", content: "{}\n" }] },
    join(data, "native"),
  );
};

/** `env` without the names `inherited` says would bring the person's own config back. */
export const envWithout = (
  env: Readonly<Record<string, string>>,
  inherited: (name: string) => boolean,
): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !inherited(name)));
