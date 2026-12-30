import { describe, expect, it } from "@effect/vitest";
import type { ApprovalAnswer, ApprovalRequest, Settings, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { LiveScreen, ScreenDriver } from "./private-screen.ts";
import type { ApprovalReach } from "../runtime/answer-reach.ts";
import { RFB_BUTTONS } from "./rfb.ts";
import { createComputerScreens } from "./screens.ts";
import { computerTools } from "./tools.ts";

const THREAD = "t-computer" as ThreadId;
const OTHER = "t-other" as ThreadId;
const ALLOW: ApprovalAnswer = { kind: "approval", decision: "allow", scope: "once" };
const DENY: ApprovalAnswer = { kind: "approval", decision: "deny", scope: "once" };

const harness = (options: {
  readonly answers?: ReadonlyArray<ApprovalAnswer>;
  readonly settings?: Partial<Settings["agents"]>;
  readonly thread?: Partial<Thread>;
  readonly unavailable?: string;
  readonly whileAsked?: (world: { settings: Partial<Settings["agents"]> }) => Promise<void>;
}) => {
  const world = {
    cards: [] as Omit<ApprovalRequest, "kind" | "id">[],
    reaches: [] as Array<ApprovalReach>,
    settings: { ...options.settings } as Partial<Settings["agents"]>,
    started: 0,
    stopped: 0,
    opened: [] as string[],
    pointer: [] as [number, number, number][],
    keys: [] as [number, boolean][],
  };
  const answers = [...(options.answers ?? [])];
  const driver: ScreenDriver = {
    unavailable: () => options.unavailable,
    reap: async () => {},
    start: async () => {
      world.started += 1;
      const screen: LiveScreen = {
        width: 1280,
        height: 800,
        capture: async () => Buffer.from("jpeg"),
        pointer: (mask, x, y) => void world.pointer.push([mask, x, y]),
        key: (keysym, down) => void world.keys.push([keysym, down]),
        open: (command) => void world.opened.push(command),
        stop: async () => {
          world.stopped += 1;
        },
        onEnded: () => {},
      };
      return screen;
    },
  };
  const screens = createComputerScreens(driver, { frameMs: 60_000 });
  const [tool] = computerTools({
    screens,
    store: {
      getThread: () => Effect.succeed({ id: THREAD, checkout: {}, ...options.thread } as Thread),
      getSettings: Effect.sync(() => ({ agents: world.settings }) as Settings),
    },
    runtimes: {
      requestApproval: (_threadId, reach, request) =>
        Effect.promise(async () => {
          world.cards.push(request);
          world.reaches.push(reach);
          await options.whileAsked?.(world);
          return answers.shift() ?? DENY;
        }),
    },
  });
  if (tool === undefined) throw new Error("no tool");
  const callAs = (threadId: ThreadId, input: Record<string, unknown>) =>
    Schema.decodeUnknownEffect(tool.input)(input).pipe(
      Effect.orDie,
      Effect.flatMap((decoded) => tool.handle(threadId, decoded, {})),
    );
  const call = (input: Record<string, unknown>) => callAs(THREAD, input);
  return { world, call, callAs, screens };
};

describe("the computer tool's approval boundaries", () => {
  it.effect("asks before a thread's first use, and starts nothing when the user says no", () =>
    Effect.gen(function* () {
      const { world, call } = harness({});
      const refused = yield* Effect.flip(call({ action: "screenshot" }));
      expect(refused.message).toContain("declined");
      expect(refused.approvalRequired).toBe(true);
      expect(world.cards).toHaveLength(1);
      expect(world.reaches).toEqual(["localApp"]);
      expect(world.started).toBe(0);
    }),
  );

  it.effect("asks once per thread for the screen, and again for every app it starts", () =>
    Effect.gen(function* () {
      const { world, call } = harness({ answers: [ALLOW, ALLOW, ALLOW] });
      yield* call({ action: "open", command: "foot" });
      expect(world.cards).toHaveLength(2);
      expect(world.cards[1]?.input).toEqual({ action: "open", command: "foot" });
      expect(world.opened).toEqual(["foot"]);
      yield* call({ action: "left_click", coordinate: [40, 50] });
      expect(world.cards).toHaveLength(2);
      yield* call({ action: "open", command: "foot -T second" });
      expect(world.cards).toHaveLength(3);
      expect(world.started).toBe(1);
    }),
  );

  it.effect("a denied app never starts, though the screen was allowed", () =>
    Effect.gen(function* () {
      const { world, call } = harness({ answers: [ALLOW] });
      const refused = yield* Effect.flip(call({ action: "open", command: "foot" }));
      expect(refused.approvalRequired).toBe(true);
      expect(world.opened).toEqual([]);
      expect(world.started).toBe(0);
    }),
  );

  it.effect("turned off in Settings, it refuses without a card", () =>
    Effect.gen(function* () {
      const { world, call } = harness({ settings: { privateScreen: false }, answers: [ALLOW] });
      const refused = yield* Effect.flip(call({ action: "screenshot" }));
      expect(refused.message).toContain("turned off");
      expect(world.cards).toHaveLength(0);
      expect(world.started).toBe(0);
    }),
  );

  it.effect("a card allowed after the setting was turned off starts no screen", () =>
    Effect.gen(function* () {
      const { world, call } = harness({
        answers: [ALLOW],
        whileAsked: async (during) => {
          during.settings = { privateScreen: false };
        },
      });
      const refused = yield* Effect.flip(call({ action: "screenshot" }));
      expect(refused.message).toContain("turned off");
      expect(world.started).toBe(0);
    }),
  );

  it.effect("a card allowed after another thread took the screen leaves that thread's alone", () =>
    Effect.gen(function* () {
      const taking = { now: false };
      const { world, call, screens } = harness({
        answers: [ALLOW, ALLOW],
        whileAsked: async () => {
          if (taking.now) await screens.screenFor(OTHER);
        },
      });
      yield* call({ action: "screenshot" });
      taking.now = true;
      const refused = yield* Effect.flip(call({ action: "open", command: "foot" }));
      expect(refused.message).toContain("changed hands");
      expect(screens.owner()).toBe(OTHER);
      expect(world.opened).toEqual([]);
    }),
  );

  it.effect("a dream, or a machine with no private screen, gets none and no card", () =>
    Effect.gen(function* () {
      const dream = harness({ thread: { role: "dream" }, answers: [ALLOW] });
      yield* Effect.flip(dream.call({ action: "screenshot" }));
      const elsewhere = harness({
        unavailable: "A private screen needs a Hyprland session so far.",
      });
      const refused = yield* Effect.flip(elsewhere.call({ action: "screenshot" }));
      expect(refused.message).toContain("Hyprland");
      expect(dream.world.cards.length + elsewhere.world.cards.length).toBe(0);
    }),
  );
});

describe("the computer tool's actions", () => {
  it.effect("clicks and types on the private screen only, and refuses a point off it", () =>
    Effect.gen(function* () {
      const { world, call } = harness({ answers: [ALLOW] });
      yield* call({ action: "left_click", coordinate: [40, 50] });
      expect(world.pointer).toEqual([
        [0, 40, 50],
        [RFB_BUTTONS.left, 40, 50],
        [0, 40, 50],
      ]);
      yield* call({ action: "type", text: "hi" });
      yield* call({ action: "key", text: "ctrl+l" });
      expect(world.keys).toEqual([
        [0x68, true],
        [0x68, false],
        [0x69, true],
        [0x69, false],
        [0xffe3, true],
        [0x6c, true],
        [0x6c, false],
        [0xffe3, false],
      ]);
      const off = yield* Effect.flip(call({ action: "left_click", coordinate: [5000, 10] }));
      expect(off.message).toContain("off the 1280×800 screen");
    }),
  );

  it.effect("stop asks first, ends the screen when allowed, and the next use asks again", () =>
    Effect.gen(function* () {
      const { world, call } = harness({ answers: [ALLOW, DENY, ALLOW] });
      yield* call({ action: "screenshot" });
      const kept = yield* Effect.flip(call({ action: "stop" }));
      expect(kept.approvalRequired).toBe(true);
      expect(world.stopped).toBe(0);
      yield* call({ action: "stop" });
      expect(world.stopped).toBe(1);
      yield* Effect.flip(call({ action: "screenshot" }));
      expect(world.cards).toHaveLength(4);
    }),
  );

  it.effect("a thread can't stop, see or drive another thread's screen", () =>
    Effect.gen(function* () {
      const { world, call, callAs } = harness({ answers: [ALLOW, ALLOW, ALLOW] });
      yield* call({ action: "open", command: "foot" });
      const noScreen = yield* Effect.flip(callAs(OTHER, { action: "stop" }));
      expect(noScreen.message).toContain("no private screen");
      expect([world.cards.length, world.stopped]).toEqual([2, 0]);

      yield* callAs(OTHER, { action: "screenshot" });
      expect(world.cards[2]?.description).toContain("ends that screen and everything on it");
      expect([world.started, world.stopped]).toEqual([2, 1]);

      yield* Effect.flip(call({ action: "left_click", coordinate: [1, 1] }));
      expect(world.cards).toHaveLength(4);
      expect(world.pointer).toEqual([]);
    }),
  );

  it.effect("what watchers are told of an app start leaves the command out", () =>
    Effect.gen(function* () {
      const { call, screens } = harness({ answers: [ALLOW, ALLOW] });
      const told: string[] = [];
      screens.watch((event) => {
        if (event.type === "screen" && event.screen?.action !== undefined)
          told.push(event.screen.action.summary);
      }, false);
      yield* call({ action: "open", command: "env API_KEY=hunter2 foot" });
      expect(told).toEqual(["Started an app"]);
    }),
  );
});
