/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answers: number[] = [];
vi.mock("electron", () => ({
  dialog: { showMessageBox: () => Promise.resolve({ response: answers.shift() ?? 1 }) },
}));

const { installAwareness } = await import("./awareness-ipc.ts");
const { Channels } = await import("../../channels.ts");

const page = {};

const settle = () => new Promise((resolve) => setImmediate(resolve));

const setUp = () => {
  const on = new Map<string, (event: { sender: object }, arg: unknown) => void>();
  const handle = new Map<string, (arg: unknown, event: { sender: object }) => unknown>();
  installAwareness(
    {
      on: (channel, handler) => on.set(channel, handler as never),
      handle: (channel, handler) => handle.set(channel, handler as never),
    },
    {
      own: (sender) => sender === page,
      window: () => undefined,
      title: "Gram companion",
      storePath: join(mkdtempSync(join(tmpdir(), "gram-awareness-")), "companion.json"),
      log: () => undefined,
    },
  );
  return {
    tell: async (look: "ask" | "allow") => {
      on.get(Channels.companionAwareness)?.({ sender: page }, { ambient: false, look, hidden: [] });
      await settle();
    },
    look: (request: object) => handle.get(Channels.companionLook)?.(request, { sender: page }),
  };
};

describe("a look the companion's page didn't ask a card for", () => {
  beforeEach(() => {
    answers.length = 0;
    vi.stubEnv("HYPRLAND_INSTANCE_SIGNATURE", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is refused while the person kept Ask in the shell's dialog, whatever the page was told", async () => {
    const { tell, look } = setUp();
    await tell("ask");
    answers.push(1);
    await tell("allow");
    expect(await look({ trigger: "control", unasked: true })).toEqual({ ok: false, reason: "ask" });
  });

  it("goes on once the person allowed it there", async () => {
    const { tell, look } = setUp();
    await tell("ask");
    answers.push(0);
    await tell("allow");
    expect(await look({ trigger: "control", unasked: true })).not.toEqual({
      ok: false,
      reason: "ask",
    });
  });
});
