import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sleep } from "@/lib/sleep";

import { IDLE_AFTER_MS, isPresent, watchPresence, type PresenceHost } from "./presence";

describe("isPresent", () => {
  const here = { visible: true, focused: true, idleMs: 0, system: null } as const;

  it("needs the window on screen, focused and touched lately, with the OS not saying away", () => {
    expect(isPresent(here)).toBe(true);
    expect(isPresent({ ...here, system: true })).toBe(true);
    expect(isPresent({ ...here, visible: false })).toBe(false);
    expect(isPresent({ ...here, focused: false })).toBe(false);
    expect(isPresent({ ...here, system: false })).toBe(false);
  });

  it("counts a focused window left untouched for the idle time as away", () => {
    expect(isPresent({ ...here, idleMs: IDLE_AFTER_MS - 1 })).toBe(true);
    expect(isPresent({ ...here, idleMs: IDLE_AFTER_MS })).toBe(false);
  });
});

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

const fakeHost = () => {
  let focused = true;
  let visibility: DocumentVisibilityState = "visible";
  const handlers = new Map<string, Array<(event: { isTrusted: boolean }) => void>>();
  let system: ((present: boolean | null) => void) | undefined;
  const on = (type: string, listener: (event: { isTrusted: boolean }) => void) =>
    handlers.set(type, [...(handlers.get(type) ?? []), listener]);
  const fire = (type: string, isTrusted = true) => {
    for (const listener of handlers.get(type) ?? []) listener({ isTrusted });
  };
  const host: PresenceHost = {
    window: { addEventListener: on },
    document: {
      get visibilityState() {
        return visibility;
      },
      hasFocus: () => focused,
      addEventListener: on,
    },
    now: () => Date.now(),
    sleep,
    system: {
      get: () => Promise.resolve(null),
      onChange: (callback) => {
        system = callback;
        return () => undefined;
      },
    },
  };
  return {
    host,
    fire,
    advance: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    blur: () => {
      focused = false;
      fire("blur");
    },
    focus: () => {
      focused = true;
      fire("focus");
    },
    hide: () => {
      visibility = "hidden";
      fire("visibilitychange");
    },
    tellSystem: (present: boolean | null) => system?.(present),
  };
};

describe("watchPresence", () => {
  it("goes away after the idle time with the window still focused, and back on input", async () => {
    const fake = fakeHost();
    const presence = watchPresence(fake.host);
    let changes = 0;
    presence.subscribe(() => changes++);
    expect(presence.present()).toBe(true);

    await fake.advance(IDLE_AFTER_MS - 1_000);
    fake.fire("pointermove");
    await fake.advance(IDLE_AFTER_MS - 1_000);
    expect(presence.present()).toBe(true);
    expect(changes).toBe(0);

    await fake.advance(1_000);
    expect(presence.present()).toBe(false);
    expect(changes).toBe(1);
    expect(presence.idleMs()).toBe(IDLE_AFTER_MS);

    fake.fire("keydown");
    expect(presence.present()).toBe(true);
    expect(changes).toBe(2);
  });

  it("ignores input a script made", async () => {
    const fake = fakeHost();
    const presence = watchPresence(fake.host);
    await fake.advance(IDLE_AFTER_MS);
    fake.fire("keydown", false);
    fake.fire("pointerdown", false);
    expect(presence.present()).toBe(false);
  });

  it("is away at once when the window loses focus or is hidden, or the OS says so", async () => {
    const fake = fakeHost();
    const presence = watchPresence(fake.host);
    fake.blur();
    expect(presence.present()).toBe(false);
    fake.focus();
    expect(presence.present()).toBe(true);
    fake.tellSystem(false);
    expect(presence.present()).toBe(false);
    fake.tellSystem(null);
    expect(presence.present()).toBe(true);
    fake.hide();
    expect(presence.present()).toBe(false);
  });

  it("dates leaving from the last input, and counts a return only after a real absence", async () => {
    const fake = fakeHost();
    const presence = watchPresence(fake.host);
    await fake.advance(10_000);
    fake.fire("pointerdown");
    await fake.advance(5_000);
    fake.blur();
    expect(presence.lastInputAt()).toBe(10_000);

    await fake.advance(30_000);
    fake.focus();
    expect(presence.returns()).toBe(0);

    await fake.advance(IDLE_AFTER_MS + 60_000);
    expect(presence.present()).toBe(false);
    fake.fire("pointermove");
    expect(presence.returns()).toBe(1);
  });
});
