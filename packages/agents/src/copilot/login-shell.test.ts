import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copilotShimFile } from "./gh-shim.ts";
import { prepareCopilotHome } from "./home.ts";
import { localModel } from "./local-model.testing.ts";
import { bundledCopilotRuntime, copilotHome } from "./runtime.ts";
import { openCopilotSession } from "./session.ts";

let base = "";
let server: Server | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  server?.close();
  rmSync(base, { recursive: true, force: true });
});

const probeFor = (shim: string) =>
  `if [ "$(command -v gh)" = '${shim}' ]; then w=grams; else w=other; fi; printf "gh=%s token=%s\\n" "$w" "\${GH_TOKEN:-none}"`;

/**
 * A person whose login profile, as `brew shellenv` or a dotfile would, puts their own `gh` first on
 * `PATH` and exports `GH_TOKEN`; and a local model that runs the probe through the agent's `bash` tool.
 * The probe compares `gh` with this home's own shim in the shell and prints a fixed word.
 */
const setUp = async () => {
  base = mkdtempSync(join(tmpdir(), "gram-copilot-login-"));
  const home = join(base, "home");
  const profileBin = join(home, "profile-bin");
  mkdirSync(profileBin, { recursive: true });
  writeFileSync(join(profileBin, "gh"), "#!/bin/sh\necho persons-gh\n");
  chmodSync(join(profileBin, "gh"), 0o755);
  const profile = 'export PATH="$HOME/profile-bin:$PATH"\nexport GH_TOKEN=from-the-profile\n';
  for (const file of [".bash_profile", ".profile", ".bashrc", ".zprofile", ".zshenv", ".zshrc"])
    writeFileSync(join(home, file), profile);
  const repo = join(base, "repo");
  execFileSync("git", ["init", "-q", repo]);
  const gramHome = copilotHome(join(base, "data"));
  const probe = probeFor(copilotShimFile(gramHome));
  const model = await localModel(probe);
  server = model.server;
  const { answers, opened } = model;
  return { home, repo, answers, opened, gramHome, probe };
};

const SHELLS = ["/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "a Copilot session's shell, on the pinned runtime",
  () => {
    it.each(SHELLS)(
      "keeps Gram's gh first and the profile's GH_TOKEN out, for a command and the agent's bash (%s)",
      async (shell) => {
        const { home, repo, answers, opened, gramHome, probe } = await setUp();
        const runtime = bundledCopilotRuntime();
        const shellOutput = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const session = yield* openCopilotSession(
                {
                  launch: {
                    runtimePath: "path" in runtime ? runtime.path : "",
                    home: prepareCopilotHome(gramHome),
                    inheritedEnv: {
                      PATH: "/usr/bin:/bin",
                      HOME: home,
                      SHELL: shell,
                      BASH_ENV: join(home, ".bashrc"),
                      ENV: join(home, ".profile"),
                    },
                  },
                  newMessageId: () => MessageId.make(`m-${Math.random()}`),
                },
                { threadId: ThreadId.make("t"), cwd: repo, permissionMode: "bypassPermissions" },
              );
              const asked = yield* Effect.promise(() =>
                opened[0]!.rpc.shell.executeUserRequested({ requestId: "r1", command: probe }),
              );
              const ended = yield* Effect.forkScoped(
                session.events.pipe(
                  Stream.takeUntil((event: AgentEvent) => event.type === "turnEnd"),
                  Stream.runDrain,
                ),
              );
              yield* session.send({ text: "go" });
              yield* Fiber.join(ended);
              return String(asked.output);
            }),
          ),
        );
        const expected = "gh=grams token=none";
        expect(shellOutput).toContain(expected);
        expect(answers.join("\n")).toContain(expected);
      },
      90_000,
    );
  },
);
