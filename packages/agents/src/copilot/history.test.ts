import { MessageId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";

import { writeCopilotSignIn } from "./account.ts";
import { fakeLaunch, QUICK } from "./fake-launch.testing.ts";
import { makeCopilotHost } from "./host.ts";

const hostIn = (fake: ReturnType<typeof fakeLaunch>, signedIn = true) => {
  if (signedIn)
    writeCopilotSignIn(fake.launch.home, { login: "octo-test", host: "github.com", at: 1 });
  return makeCopilotHost({
    runtimePath: Effect.succeed(fake.launch.runtimePath),
    home: fake.launch.home,
    inheritedEnv: Effect.succeed(fake.launch.inheritedEnv),
    workDir: fake.dir,
    newMessageId: () => MessageId.make("history"),
    timing: QUICK,
  });
};

describe("Copilot's past sessions", () => {
  it("lists only the folder's own sessions, titled by Copilot's summary", async () => {
    const fake = fakeLaunch();
    const sessions = await Effect.runPromise(hostIn(fake).listSessions!({ cwd: fake.dir }));
    expect(sessions).toEqual([
      expect.objectContaining({ agentSessionId: "past-1", title: "Fix the build", cwd: fake.dir }),
    ]);
  });

  it("reads the main conversation back, tools with their reply and no sub-agent's words", async () => {
    const fake = fakeLaunch();
    const host = hostIn(fake);
    const read = await Effect.runPromise(
      host.readSession!({ cwd: fake.dir, agentSessionId: "past-1" }),
    );
    expect(read.messages.map((message) => [message.role, message.text])).toEqual([
      ["user", "Fix the build"],
      ["assistant", "The build passes now."],
    ]);
    expect(read.messages[1]?.tools).toEqual([
      { name: "bash", input: '{"command":"make"}', output: "ok" },
    ]);
    const preview = await Effect.runPromise(
      host.previewSession!({ cwd: fake.dir, agentSessionId: "past-1" }),
    );
    expect(preview).toEqual({ firstPrompt: "Fix the build", lastReply: "The build passes now." });
  });

  it("reads nothing of a session run in another folder", async () => {
    const fake = fakeLaunch("user", { FAKE_COPILOT_PAST_CWD: "/elsewhere" });
    const missing = await Effect.runPromise(
      Effect.flip(hostIn(fake).readSession!({ cwd: fake.dir, agentSessionId: "past-1" })),
    );
    expect(missing._tag).toBe("NotFound");
  });

  it("starts no runtime to list sessions until Gram has noted a sign-in", async () => {
    const fake = fakeLaunch();
    const refused = await Effect.runPromise(
      Effect.flip(hostIn(fake, false).listSessions!({ cwd: fake.dir })),
    );
    expect(refused.reason).toBe("not-logged-in");
  });
});
