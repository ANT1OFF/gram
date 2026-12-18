import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AgentUnavailable, fieldsOf, MessageId, ThreadId } from "@gram/contracts";
import {
  copilotHome,
  makeCopilotHost,
  prepareCopilotHome,
  writeCopilotSignIn,
} from "@gram/agents/copilot";
import * as Effect from "effect/Effect";

import {
  COPILOT_RUNTIME_PACKAGES,
  COPILOT_RUNTIME_SDK_VERSION,
  copilotEntrypoint,
  copilotPlatform,
  ensureCopilotRuntime,
  leaseInstalledCopilotRuntime,
  smokeCopilotRuntime,
} from "./copilot-runtime.ts";
import { makeRuntimeStore, runtimeRoot } from "./store.ts";
import { tarGz } from "./tar.testing.ts";

const fakeRuntime = join(
  dirname(fileURLToPath(import.meta.resolve("@gram/agents/copilot"))),
  "runtime-fake.ts",
);

/**
 * The synthetic Copilot package every instance in `dataDir` fetches, byte for byte the same: its
 * runtime is a launcher that runs the agents' fake runtime (`runtime-fake.ts`) on this Node.
 */
export const syntheticPackage = (dataDir: string, platform: string) => {
  const shim = join(dataDir, "fake-runtime.mjs");
  if (!existsSync(shim))
    writeFileSync(
      shim,
      `import { runFakeRuntime } from ${JSON.stringify(pathToFileURL(fakeRuntime).href)};\nrunFakeRuntime();\n`,
    );
  const bytes = tarGz(
    [
      {
        name: "package.json",
        body: JSON.stringify({
          name: `@microsoft/copilot-sdk-${platform}`,
          version: COPILOT_RUNTIME_SDK_VERSION,
        }),
      },
      {
        name: copilotEntrypoint(platform),
        body: `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(shim)} "$@"\n`,
        mode: 0o755,
      },
      { name: "builtin/skill.md", body: "an asset the runtime reads" },
    ].map((entry) => ({ ...entry, name: `package/${entry.name}` })),
  );
  return { bytes, integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}` };
};

const say = (line: string) => process.stdout.write(`${line}\n`);

const hold = async (step: string) => {
  if (process.env["FAKE_HOLD"] !== step) return;
  say("holding");
  await sleep(10 * 60_000);
};

/**
 * One Gram instance on data folder `dataDir`, for tests, wired as `main.ts` wires Copilot:
 * - `ensure`: installs the runtime (`ensureCopilotRuntime`) from the synthetic package, logging
 *   each fetch to `<dataDir>/fetches.log`; `FAKE_HOLD=fetch|smoke` stops it there (printing
 *   `holding`) for the test to kill. Prints `exe <path>`.
 * - `session`: opens a Copilot session on the runtime it leases (`leaseInstalledCopilotRuntime`)
 *   through `makeCopilotHost`, prints `running <runtime pid>`, and holds it until its input
 *   closes, then prints `closed`.
 */
export const runInstance = async (mode: string, dataDir: string): Promise<void> => {
  const platform = copilotPlatform()!;
  const store = makeRuntimeStore(runtimeRoot(dataDir), "copilot");
  const { bytes, integrity } = syntheticPackage(dataDir, platform);
  if (mode === "ensure") {
    const pins = COPILOT_RUNTIME_PACKAGES.map((each) =>
      each.platform === platform ? { ...each, npm: { ...each.npm, integrity } } : each,
    );
    const exe = await Effect.runPromise(
      ensureCopilotRuntime(
        {
          store,
          platform,
          now: Date.now,
          downloader: {
            fetch: (_artifact, into) =>
              Effect.promise(async () => {
                appendFileSync(join(dataDir, "fetches.log"), `fetch ${process.pid}\n`);
                await hold("fetch");
                const path = join(into, "package.tgz");
                await writeFile(path, bytes);
                return { path, integrity };
              }),
          },
          smoke: (executable, version) =>
            Effect.promise(() => hold("smoke")).pipe(
              Effect.andThen(smokeCopilotRuntime(executable, version)),
            ),
        },
        pins,
      ),
    );
    say(`exe ${exe}`);
  }
  if (mode === "session") {
    const home = prepareCopilotHome(copilotHome(dataDir));
    writeCopilotSignIn(home, { login: "octo-test", host: "github.com", at: 1 });
    const record = join(dataDir, `record-${process.pid}.jsonl`);
    const work = join(dataDir, "work");
    mkdirSync(work, { recursive: true });
    let ids = 0;
    const host = makeCopilotHost({
      runtimePath: leaseInstalledCopilotRuntime(store, platform).pipe(
        Effect.mapError(
          (error) => new AgentUnavailable({ agent: "copilot", message: error.message }),
        ),
        Effect.flatMap((path) =>
          path === undefined
            ? Effect.fail(new AgentUnavailable({ agent: "copilot", message: "no runtime" }))
            : Effect.succeed(path),
        ),
      ),
      home,
      inheritedEnv: Effect.succeed({
        PATH: process.env["PATH"],
        HOME: dataDir,
        FAKE_COPILOT_RECORD: record,
      }),
      workDir: home.root,
      newMessageId: () => MessageId.make(`m-${++ids}`),
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* host.open({ threadId: ThreadId.make("t-session"), cwd: work });
          const start = readFileSync(record, "utf8").split("\n")[0]!;
          say(`running ${String(fieldsOf(JSON.parse(start)).get("pid"))}`);
          yield* Effect.promise(
            () => new Promise<void>((ended) => process.stdin.once("end", ended).resume()),
          );
        }),
      ),
    );
    say("closed");
  }
};

await runInstance(process.argv[2] ?? "", process.argv[3] ?? "");
