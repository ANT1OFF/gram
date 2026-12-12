import { MessageId, ThreadId, type AgentEvent } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "a shell card on the pinned runtime",
  () => {
    it.each([
      ["deny", false],
      ["allow", true],
    ] as const)(
      "runs the command only when its card is allowed (%s)",
      async (decision, runs) => {
        base = mkdtempSync(join(tmpdir(), "gram-copilot-deny-"));
        const repo = join(base, "repo");
        execFileSync("git", ["init", "-q", repo]);
        const marker = join(base, "ran");
        const model = await localModel(`touch ${marker}`);
        server = model.server;
        const runtime = bundledCopilotRuntime();
        const asked = await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              const session = yield* openCopilotSession(
                {
                  launch: {
                    runtimePath: "path" in runtime ? runtime.path : "",
                    home: prepareCopilotHome(copilotHome(join(base, "data"))),
                    inheritedEnv: { PATH: "/usr/bin:/bin", HOME: base },
                  },
                  newMessageId: () => MessageId.make(`m-${Math.random()}`),
                },
                { threadId: ThreadId.make("t"), cwd: repo, permissionMode: "default" },
              );
              const cards: Array<string> = [];
              const ended = yield* Effect.forkScoped(
                session.events.pipe(
                  Stream.takeUntil((event: AgentEvent) => event.type === "turnEnd"),
                  Stream.runForEach((event) => {
                    if (event.type !== "request" || event.request.kind !== "approval")
                      return Effect.void;
                    cards.push(`${event.request.toolName} ${JSON.stringify(event.request.input)}`);
                    return Effect.ignore(
                      session.respond(event.request.id, {
                        kind: "approval",
                        decision,
                        scope: "once",
                      }),
                    );
                  }),
                ),
              );
              yield* session.send({ text: "go" });
              yield* Fiber.join(ended);
              return cards;
            }),
          ),
        );
        if (runs) {
          expect(asked.length).toBeGreaterThan(0);
          expect(
            asked.every((each) => each.startsWith("shell ") && each.includes(`touch ${marker}`)),
          ).toBe(true);
        } else expect(asked.map((each) => each.split(" ")[0])).toEqual(["shell"]);
        expect(existsSync(marker)).toBe(runs);
      },
      90_000,
    );
  },
);
