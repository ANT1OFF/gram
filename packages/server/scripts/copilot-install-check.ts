// A check of Gram's install of GitHub Copilot's pinned runtime on this machine, through the code
// the app runs: your own `npm pack` of the pinned package, the integrity check, the unpack, the
// digest of every file, the smoke test (the runtime asked its version over stdio, in an empty
// scratch HOME), the selection, a second install that reuses it, a session's lease, and a changed
// file being noticed. It never signs in and starts no session; the runtime runs only in the smoke
// test's scratch HOME. npm uses your own npm config (its registry, proxy and any registry login),
// as Gram's install does, but caches into the scratch folder, not your ~/.npm. Everything is in that
// scratch folder, deleted at the end, and Gram's own store (in its data folder, or
// %LOCALAPPDATA%\Gram\agents on Windows) is never touched. It downloads about 100 MB. Run it from
// the repo root: `bun packages/server/scripts/copilot-install-check.ts`.
import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { arch, platform, release, tmpdir } from "node:os";
import { join } from "node:path";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";

import {
  COPILOT_RUNTIME_VERSION,
  copilotNpmDownloader,
  copilotPlatform,
  ensureCopilotRuntime,
  installedCopilotReceipt,
  leaseInstalledCopilotRuntime,
  smokeCopilotRuntime,
} from "../src/agent-runtime/copilot-runtime.ts";
import { makeRuntimeStore } from "../src/agent-runtime/store.ts";

const say = (line: string) => process.stdout.write(`${line}\n`);

const scratch = mkdtempSync(join(tmpdir(), "gram-copilot-install-"));
process.env["npm_config_cache"] = join(scratch, "npm-cache");
let removed = false;
const removeScratch = () => {
  if (removed) return;
  removed = true;
  for (let attempt = 0; attempt < 5 && existsSync(scratch); attempt++) {
    try {
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      continue;
    }
  }
  say(existsSync(scratch) ? `Scratch folder NOT removed: delete ${scratch}` : "Scratch removed.");
};
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => {
    removeScratch();
    process.exit(130);
  });

interface Step {
  readonly step: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly detail?: string;
}
const steps: Step[] = [];
const timed = async <A>(
  step: string,
  run: () => Promise<A>,
  judge: (value: A) => string | undefined = () => undefined,
): Promise<A | undefined> => {
  const started = performance.now();
  try {
    const value = await run();
    const problem = judge(value);
    const ms = Math.round(performance.now() - started);
    steps.push({ step, ok: problem === undefined, ms, ...(problem ? { detail: problem } : {}) });
    say(
      `${problem === undefined ? "ok  " : "FAIL"} ${step} (${ms} ms)${problem ? `: ${problem}` : ""}`,
    );
    return problem === undefined ? value : undefined;
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    const detail = error instanceof Error ? error.message : JSON.stringify(error);
    steps.push({ step, ok: false, ms, detail });
    say(`FAIL ${step} (${ms} ms): ${detail}`);
    return undefined;
  }
};

const sizeOf = async (dir: string): Promise<number> => {
  let bytes = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) bytes += statSync(join(entry.parentPath, entry.name)).size;
  return bytes;
};

const target = copilotPlatform();
say(`Scratch folder: ${scratch}`);
say(`Machine: ${platform()} ${release()} ${arch()}, runtime package: ${target ?? "none"}`);
const store = makeRuntimeStore(join(scratch, "agents"), "copilot");
const run = <A, E>(effect: Effect.Effect<A, E, Proc>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.mapError((error) => new Error(JSON.stringify(error))),
      Effect.provide(ProcLive),
    ),
  );
const install = Effect.gen(function* () {
  const proc = yield* Proc;
  return yield* ensureCopilotRuntime({
    store,
    downloader: copilotNpmDownloader(proc),
    smoke: smokeCopilotRuntime,
    platform: target,
    now: Date.now,
  });
});

try {
  const first = await timed("install: npm pack, integrity, unpack, digest, smoke, select", () =>
    run(install),
  );
  if (first !== undefined) {
    await timed(
      "a second install reuses the selected tree",
      () => run(install),
      (again) => (again === first ? undefined : `got ${again}, not ${first}`),
    );
    await timed(
      "a session's lease finds it",
      () => run(Effect.scoped(leaseInstalledCopilotRuntime(store, target))),
      (leased) => (leased === first ? undefined : `leased ${String(leased)}`),
    );
    await timed("the runtime answers its version again", () =>
      run(smokeCopilotRuntime(first, COPILOT_RUNTIME_VERSION)),
    );
    const found = await run(installedCopilotReceipt(store, target));
    const tree = found && join(store.versionDir(found.receipt.id), found.receipt.tree);
    if (tree !== undefined) {
      say(`Tree: ${((await sizeOf(tree)) / 1e6).toFixed(0)} MB on disk`);
      await timed(
        "a changed file is noticed and the tree refused",
        async () => {
          appendFileSync(join(tree, "package.json"), " ");
          return run(installedCopilotReceipt(store, target));
        },
        (after) => (after === undefined ? undefined : "the changed tree was still selected"),
      );
    }
  }
} finally {
  removeScratch();
}

const passed = steps.length > 0 && steps.every((each) => each.ok);
say(
  JSON.stringify(
    {
      result: passed ? "PASS" : "FAIL",
      machine: `${platform()} ${release()} ${arch()}`,
      runtimePackage: target ?? null,
      runtimeVersion: COPILOT_RUNTIME_VERSION,
      steps,
    },
    null,
    2,
  ),
);
process.exit(passed ? 0 : 1);
