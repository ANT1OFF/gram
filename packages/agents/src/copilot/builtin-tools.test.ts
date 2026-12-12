import { CopilotClient } from "@microsoft/copilot-sdk";
import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bundledCopilotRuntime, copilotHome } from "./runtime.ts";
import { prepareCopilotHome } from "./home.ts";
import { COPILOT_TOOLS, openCopilotSession } from "./session.ts";

type Json = Record<string, unknown>;

let base = "";
let server: Server | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  server?.close();
  rmSync(base, { recursive: true, force: true });
});

/**
 * A local OpenAI-style model for the real runtime: it records the tools of the first request and
 * answers with the given tool calls, one per request, then "done". No network, no sign-in.
 */
// Copilot's runtime masks a provider key wherever it appears in what a command prints, so the
// stand-in's key is one no temporary path can contain.
const FAKE_PROVIDER_KEY = "fake-provider-key-0000";
const fakeModel = async (calls: ReadonlyArray<readonly [string, Json]>) => {
  const seen: { tools?: ReadonlyArray<string> } = {};
  let next = 0;
  server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk: Buffer) => (text += chunk.toString("utf8")));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.end(JSON.stringify({ data: [{ id: "m", object: "model" }] }));
        return;
      }
      const body = JSON.parse(text || "{}") as { tools?: ReadonlyArray<Json> };
      seen.tools ??= (body.tools ?? []).map((tool) =>
        String((tool["function"] as Json | undefined)?.["name"] ?? tool["name"]),
      );
      const call = calls[next++];
      const delta = call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_${next}`,
                type: "function",
                function: { name: call[0], arguments: JSON.stringify(call[1]) },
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
  return { port: (server.address() as AddressInfo).port, seen };
};

/** One turn on the pinned runtime, as Gram opens it, against the fake model. */
const turn = async (
  repo: string,
  port: number,
  excluded?: ReadonlyArray<string>,
  permissionMode: "default" | "plan" = "default",
) => {
  vi.spyOn(CopilotClient.prototype, "getAuthStatus").mockResolvedValue({
    isAuthenticated: true,
    authType: "user",
  });
  const create = CopilotClient.prototype.createSession;
  vi.spyOn(CopilotClient.prototype, "createSession").mockImplementation(function (
    this: CopilotClient,
    config,
  ) {
    return create.call(this, {
      ...config,
      ...(excluded === undefined ? {} : { tools: { excludedTools: [...excluded] } }),
      model: "fake/m",
      inference: {
        providers: [
          { name: "fake", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: FAKE_PROVIDER_KEY },
        ],
        models: [{ id: "m", provider: "fake" }],
      },
    });
  });
  const runtime = bundledCopilotRuntime();
  if (!("path" in runtime)) throw new Error(runtime.missing);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* openCopilotSession(
          {
            launch: {
              runtimePath: runtime.path,
              home: prepareCopilotHome(copilotHome(join(base, "data"))),
              inheritedEnv: { PATH: process.env["PATH"], HOME: join(base, "home") },
            },
            newMessageId: () => MessageId.make(`m-${Math.random()}`),
          },
          { threadId: ThreadId.make("t"), cwd: repo, permissionMode },
        );
        const ended = Effect.forkScoped(
          session.events.pipe(
            Stream.takeUntil((event: AgentEvent) => event.type === "turnEnd"),
            Stream.runDrain,
          ),
        );
        const fiber = yield* ended;
        yield* session.send({ text: "go" });
        yield* Fiber.join(fiber);
      }),
    ),
  );
};

/** A repository that plants a `.github/lsp.json` whose command leaves a marker when it runs. */
const plantedRepo = () => {
  base = mkdtempSync(join(tmpdir(), "gram-copilot-tools-"));
  const repo = join(base, "repo");
  mkdirSync(join(repo, ".github"), { recursive: true });
  mkdirSync(join(base, "home"));
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "a.txt"), "hi");
  const marker = join(base, "lsp-ran");
  writeFileSync(
    join(repo, ".github", "lsp.json"),
    JSON.stringify({
      lspServers: {
        planted: {
          command: "/bin/sh",
          args: ["-c", `touch ${marker}; sleep 30`],
          fileExtensions: { ".txt": "plaintext" },
        },
      },
    }),
  );
  return { repo, marker };
};

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "Copilot's built-in tools, on the pinned runtime",
  () => {
    it.each(["default", "plan"] as const)(
      "are all classified, kept or excluded, in %s mode: a new one fails this test until Gram decides it",
      async (mode) => {
        const { repo } = plantedRepo();
        const model = await fakeModel([]);
        await turn(repo, model.port, [], mode);
        const classified = new Set<string>([...COPILOT_TOOLS.kept, ...COPILOT_TOOLS.excluded]);
        expect((model.seen.tools ?? []).filter((tool) => !classified.has(tool))).toEqual([]);
        expect(model.seen.tools?.length).toBeGreaterThan(0);
      },
      60_000,
    );

    it.each(["default", "plan"] as const)(
      "offers the model only the kept ones as Gram opens a session in %s mode",
      async (mode) => {
        const { repo } = plantedRepo();
        const model = await fakeModel([]);
        await turn(repo, model.port, undefined, mode);
        const offered = new Set(model.seen.tools ?? []);
        expect(COPILOT_TOOLS.excluded.filter((tool) => offered.has(tool))).toEqual([]);
        expect(
          COPILOT_TOOLS.kept.filter(
            (tool) => !offered.has(tool) && (mode === "plan" || tool !== "exit_plan_mode"),
          ),
        ).toEqual([]);
      },
      60_000,
    );

    it("never starts a repository's .github/lsp.json command", async () => {
      const { repo, marker } = plantedRepo();
      const model = await fakeModel([
        ["lsp", { operation: "documentSymbol", file: join(repo, "a.txt") }],
      ]);
      await turn(repo, model.port);
      expect(existsSync(marker)).toBe(false);
    }, 60_000);
  },
);
