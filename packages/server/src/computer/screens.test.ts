import type { ComputerViewEvent, ThreadId } from "@gram/contracts";
import { describe, expect, it, vi } from "vitest";

import type { LiveScreen, ScreenDriver } from "./private-screen.ts";
import { createComputerScreens } from "./screens.ts";

const THREAD = "t-screen" as ThreadId;

const fakeDriver = () => {
  const world = { started: 0, stopped: 0, picture: "one", end: () => {} };
  const driver: ScreenDriver = {
    unavailable: () => undefined,
    reap: async () => {},
    start: async () => {
      world.started += 1;
      const screen: LiveScreen = {
        width: 1280,
        height: 800,
        capture: async () => Buffer.from(world.picture),
        pointer: () => {},
        key: () => {},
        open: () => {},
        stop: async () => {
          world.stopped += 1;
        },
        onEnded: (listener) => {
          world.end = listener;
        },
      };
      return screen;
    },
  };
  return { world, driver };
};

const kinds = (events: readonly ComputerViewEvent[]) =>
  events.map((event) =>
    event.type === "frame"
      ? "frame"
      : event.screen === null
        ? (event.status?.kind ?? "none")
        : (event.screen.action?.summary ?? "live"),
  );

describe("the private screen's feed", () => {
  it("starts no screen for a watcher, and shows one a thread started with its frames", async () => {
    const { world, driver } = fakeDriver();
    const screens = createComputerScreens(driver, { frameMs: 60_000 });
    const seen: ComputerViewEvent[] = [];
    const end = screens.watch((event) => seen.push(event));
    expect(world.started).toBe(0);
    expect(kinds(seen)).toEqual(["none"]);

    await screens.screenFor(THREAD);
    screens.acted(THREAD, "Clicked at 10, 10");
    await screens.look();
    await screens.look();
    world.picture = "two";
    await screens.look();
    expect(kinds(seen)).toEqual([
      "none",
      "starting",
      "live",
      "Clicked at 10, 10",
      "frame",
      "frame",
    ]);
    expect(screens.uses(THREAD)).toBe(true);
    end();
    await screens.stop();
  });

  it("Stop ends the screen and says so, and a late watcher sees none", async () => {
    const { world, driver } = fakeDriver();
    const screens = createComputerScreens(driver, { frameMs: 60_000 });
    await screens.screenFor(THREAD);
    await screens.look();
    await screens.stop();
    expect(world.stopped).toBe(1);
    expect(screens.uses(THREAD)).toBe(false);
    const late: ComputerViewEvent[] = [];
    screens.watch((event) => late.push(event));
    expect(kinds(late)).toEqual(["none"]);
    expect(await screens.look()).toBeUndefined();
  });

  it("a screen that ends by itself is gone for its watchers", async () => {
    const { world, driver } = fakeDriver();
    const screens = createComputerScreens(driver, { frameMs: 60_000 });
    const seen: ComputerViewEvent[] = [];
    screens.watch((event) => seen.push(event));
    await screens.screenFor(THREAD);
    world.end();
    expect(kinds(seen).at(-1)).toBe("none");
    expect(screens.uses(THREAD)).toBe(false);
  });

  it("an idle screen is ended, so nothing is left running", async () => {
    const { world, driver } = fakeDriver();
    const screens = createComputerScreens(driver, { frameMs: 60_000, idleStopMs: 20 });
    await screens.screenFor(THREAD);
    await vi.waitFor(() => expect(world.stopped).toBe(1));
  });

  it("is one thread's: another thread gets a new screen, and the first one's is ended", async () => {
    const { world, driver } = fakeDriver();
    const screens = createComputerScreens(driver, { frameMs: 60_000 });
    const other = "t-other" as ThreadId;
    await screens.screenFor(THREAD);
    expect(await screens.stop(other)).toBe(false);
    expect(world.stopped).toBe(0);
    await screens.screenFor(other);
    expect([world.started, world.stopped]).toEqual([2, 1]);
    expect(screens.uses(THREAD)).toBe(false);
    expect(screens.owner()).toBe(other);
    expect(await screens.stop(other)).toBe(true);
  });

  it("a watcher that asks for no frames gets the screen's state and costs no captures", async () => {
    const { world, driver } = fakeDriver();
    let captures = 0;
    const screens = createComputerScreens(
      {
        ...driver,
        start: async () => {
          const screen = await driver.start();
          return {
            ...screen,
            capture: async () => {
              captures += 1;
              return Buffer.from(world.picture);
            },
          };
        },
      },
      { frameMs: 5 },
    );
    const seen: ComputerViewEvent[] = [];
    screens.watch((event) => seen.push(event), false);
    await screens.screenFor(THREAD);
    screens.acted(THREAD, "Clicked");
    await vi.waitFor(() => expect(kinds(seen).at(-1)).toBe("Clicked"));
    expect(kinds(seen)).not.toContain("frame");
    expect(captures).toBe(0);
  });

  it("captures only while watched and never replays a cached or in-flight frame on return", async () => {
    vi.useFakeTimers();
    const { driver } = fakeDriver();
    const late = Promise.withResolvers<Buffer>();
    const capture = vi.fn<LiveScreen["capture"]>(async () => Buffer.from("same"));
    const screens = createComputerScreens({
      ...driver,
      start: async () => ({ ...(await driver.start()), capture }),
    });
    try {
      const status: ComputerViewEvent[] = [];
      screens.watch((event) => status.push(event), false);
      await screens.screenFor(THREAD);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(capture).not.toHaveBeenCalled();
      const first: ComputerViewEvent[] = [];
      const end = screens.watch((event) => first.push(event));
      await vi.advanceTimersByTimeAsync(0);
      expect(kinds(first)).toEqual(["live", "frame"]);
      capture.mockClear();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(capture).toHaveBeenCalledTimes(150);
      expect(kinds(first)).toEqual(["live", "frame"]);

      capture.mockImplementationOnce(() => late.promise);
      await vi.advanceTimersToNextTimerAsync();
      end();
      const next: ComputerViewEvent[] = [];
      const fold = screens.watch((event) => next.push(event));
      late.resolve(Buffer.from("stale"));
      await vi.advanceTimersByTimeAsync(0);
      expect(kinds(next)).toEqual(["live"]);
      await vi.advanceTimersToNextTimerAsync();
      expect(kinds(next)).toEqual(["live", "frame"]);
      expect(next.at(-1)).toMatchObject({ jpeg: Buffer.from("same").toString("base64") });
      fold();
      capture.mockClear();
      screens.acted(THREAD, "Typing");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(capture).not.toHaveBeenCalled();
      expect(kinds(status)).toEqual(["none", "starting", "live", "Typing"]);
    } finally {
      await screens.stop();
      vi.useRealTimers();
    }
  });
});
