import { CopilotClient, type CopilotSession } from "@microsoft/copilot-sdk";
import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copilotShimFile } from "./gh-shim.ts";
import { prepareCopilotHome } from "./home.ts";
import { bundledCopilotRuntime, copilotHome } from "./runtime.ts";
import { openCopilotSession } from "./session.ts";

type Json = Record<string, unknown>;

let base = "";
let server: Server | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  server?.close();
  rmSync(base, { recursive: true, force: true });
});

// Copilot's runtime masks a provider key wherever it appears in what a command prints, so the
// stand-in's key is one no temporary path can contain.
const FAKE_PROVIDER_KEY = "fake-provider-key-0000";
const PROBE = 'printf "gh=%s token=%s\\n" "$(command -v gh)" "${GH_TOKEN:-none}"';

/**
 * A person whose login profile, as `brew shellenv` or a dotfile would, puts their own `gh` first on
 * `PATH` and exports `GH_TOKEN`; and a local model that runs `PROBE` through the agent's `bash` tool,
 * then records what the tool answered.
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
  const answers: Array<string> = [];
  let calls = 0;
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.end(JSON.stringify({ data: [{ id: "m", object: "model" }] }));
        return;
      }
      const messages =
        (JSON.parse(text || "{}") as { messages?: ReadonlyArray<Json> }).messages ?? [];
      for (const message of messages)
        if (message["role"] === "tool") answers.push(JSON.stringify(message["content"]));
      const call = calls++ === 0;
      const delta = call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({ command: PROBE, description: "probe", mode: "sync" }),
                },
              },
            ],
          }
        : { role: "assistant", content: "done" };
      const chunk = (choice: Json) =>
        `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, ...choice }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`;
      res.setHeader("content-type", "text/event-stream");
      res.end(
        chunk({ delta, finish_reason: null }) +
          chunk({ delta: {}, finish_reason: call ? "tool_calls" : "stop" }) +
          "data: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((listening) => server!.listen(0, "127.0.0.1", listening));
  const port = (server.address() as AddressInfo).port;
  vi.spyOn(CopilotClient.prototype, "getAuthStatus").mockResolvedValue({
    isAuthenticated: true,
    authType: "user",
  });
  const opened: Array<CopilotSession> = [];
  const create = CopilotClient.prototype.createSession;
  vi.spyOn(CopilotClient.prototype, "createSession").mockImplementation(async function (
    this: CopilotClient,
    config,
  ) {
    const session = await create.call(this, {
      ...config,
      model: "fake/m",
      inference: {
        providers: [
          { name: "fake", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: FAKE_PROVIDER_KEY },
        ],
        models: [{ id: "m", provider: "fake" }],
      },
    });
    opened.push(session);
    return session;
  });
  return { home, repo, answers, opened, gramHome: copilotHome(join(base, "data")) };
};

const SHELLS = ["/bin/bash", "/bin/zsh"].filter((shell) => existsSync(shell));

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "a Copilot session's shell, on the pinned runtime",
  () => {
    it.each(SHELLS)(
      "keeps Gram's gh first and the profile's GH_TOKEN out, for a command and the agent's bash (%s)",
      async (shell) => {
        const { home, repo, answers, opened, gramHome } = await setUp();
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
                opened[0]!.rpc.shell.executeUserRequested({ requestId: "r1", command: PROBE }),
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
        const expected = `gh=${copilotShimFile(gramHome)} token=none`;
        expect(shellOutput).toContain(expected);
        expect(answers.join("\n")).toContain(expected);
      },
      90_000,
    );
  },
);
