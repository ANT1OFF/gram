import { expect, it, vi } from "vitest";

import { NEAR_POLL_MS, REST_MS, RETRY_LOOK_MS, watchAmbient } from "./ambient.ts";

it("keeps a held icon awake through a second press at the drop point, then fades nearby", async () => {
  vi.useFakeTimers();
  const onPointer = vi.fn();
  let held = false;
  let x = 32;
  let icon = { x: 0, y: 0, width: 64, height: 64 };
  const stop = watchAmbient({
    idle: () => () => undefined,
    icon: () => icon,
    dragging: () => held,
    cursor: () => Promise.resolve({ x, y: 32 }),
    isSelf: () => false,
    onSurroundings: () => undefined,
    onPointer,
  });
  try {
    await vi.advanceTimersByTimeAsync(REST_MS + NEAR_POLL_MS);
    expect(onPointer).toHaveBeenLastCalledWith({ near: true, rested: true });

    held = true;
    x += 54;
    await vi.advanceTimersByTimeAsync(NEAR_POLL_MS);
    expect(onPointer).toHaveBeenLastCalledWith({ near: true, rested: true });
    held = false;
    icon = { ...icon, x: 54 };
    await vi.advanceTimersByTimeAsync(NEAR_POLL_MS);
    expect(onPointer).toHaveBeenLastCalledWith({ near: true, rested: true });

    x += 54;
    await vi.advanceTimersByTimeAsync(NEAR_POLL_MS);
    expect(onPointer).toHaveBeenLastCalledWith({ near: true, rested: false });
  } finally {
    stop();
    vi.useRealTimers();
  }
});

const calmDeps = {
  idle: () => () => undefined,
  icon: () => undefined,
  dragging: () => false,
  cursor: () => Promise.resolve(undefined),
  isSelf: () => false,
  onPointer: () => undefined,
};

const RECORDING = JSON.stringify([
  { name: "DP-1", activeWorkspace: { id: 1 }, directScanoutBlockedBy: ["WINDOWED", "RECORD"] },
]);
const NOT_RECORDING = JSON.stringify([
  { name: "DP-1", activeWorkspace: { id: 1 }, directScanoutBlockedBy: ["WINDOWED"] },
]);

const desktopReply = (command: string, monitors = "[]") =>
  command === "j/monitors"
    ? monitors
    : command === "j/activewindow"
      ? JSON.stringify({
          address: "0x1",
          pid: 7,
          title: "Slides",
          class: "slides",
          at: [0, 0],
          size: [1920, 1080],
          fullscreen: 2,
        })
      : "[]";

const desktop = () => {
  let onLine: ((line: string) => void) | undefined;
  const answers: ((text?: string) => void)[] = [];
  const shown = { monitors: "[]" };
  return {
    shown,
    held: answers,
    hyprland: {
      request: (command: string) =>
        new Promise<string>((done) =>
          answers.push((text) => done(text ?? desktopReply(command, shown.monitors))),
        ),
      events: (each: (line: string) => void) => {
        onLine = each;
        return () => undefined;
      },
    },
    emit: (line: string) => onLine?.(line),
    answerAll: () => {
      for (const answer of answers.splice(0)) answer();
    },
  };
};

it("says where nothing is watched at once, as calm and unwatched, never as sharing", () => {
  const onSurroundings = vi.fn();
  const stop = watchAmbient({ ...calmDeps, sharing: () => true, onSurroundings });
  expect(onSurroundings).toHaveBeenCalledTimes(1);
  expect(onSurroundings).toHaveBeenCalledWith({
    fullscreen: false,
    sharing: false,
    classes: [],
    watched: false,
  });
  stop();
});

it("tells nothing under Hyprland until its first look, then a share already going and the fullscreen", async () => {
  const onSurroundings = vi.fn();
  const fake = desktop();
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: fake.hyprland,
    sharing: () => true,
    onSurroundings,
  });
  try {
    expect(onSurroundings).not.toHaveBeenCalled();
    fake.answerAll();
    await vi.waitFor(() => expect(onSurroundings).toHaveBeenCalledTimes(1));
    expect(onSurroundings).toHaveBeenLastCalledWith({
      fullscreen: true,
      sharing: true,
      classes: [],
      watched: true,
    });

    fake.emit("screencast>>0,0");
    expect(onSurroundings).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(fake.held.length).toBeGreaterThanOrEqual(3));
    fake.answerAll();
    await vi.waitFor(() =>
      expect(onSurroundings).toHaveBeenLastCalledWith(
        expect.objectContaining({ sharing: false, fullscreen: true }),
      ),
    );
  } finally {
    stop();
  }
});

it("sees a share no event told of, from a look at the monitors, and keeps it while another still copies", async () => {
  const onSurroundings = vi.fn();
  const fake = desktop();
  fake.shown.monitors = RECORDING;
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: fake.hyprland,
    sharing: () => false,
    onSurroundings,
  });
  try {
    fake.answerAll();
    await vi.waitFor(() => expect(onSurroundings).toHaveBeenCalledTimes(1));
    expect(onSurroundings).toHaveBeenLastCalledWith(
      expect.objectContaining({ sharing: true, watched: true }),
    );

    fake.emit("screencast>>1,0");
    fake.emit("screencast>>0,0");
    await vi.waitFor(() => expect(fake.held.length).toBeGreaterThanOrEqual(3));
    fake.answerAll();
    await vi.waitFor(() => expect(fake.held).toHaveLength(0));
    expect(onSurroundings).toHaveBeenCalledTimes(1);

    fake.shown.monitors = NOT_RECORDING;
    fake.emit("screencast>>0,0");
    await vi.waitFor(() => expect(fake.held.length).toBeGreaterThanOrEqual(3));
    fake.answerAll();
    await vi.waitFor(() =>
      expect(onSurroundings).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: false })),
    );
  } finally {
    stop();
  }
});

it("drops a look that comes back after a newer one started", async () => {
  vi.useFakeTimers();
  const onSurroundings = vi.fn();
  const fake = desktop();
  const stop = watchAmbient({ ...calmDeps, hyprland: fake.hyprland, onSurroundings });
  try {
    const first = fake.held.splice(0);
    fake.emit("fullscreen>>0");
    await vi.advanceTimersByTimeAsync(200);
    const second = fake.held.splice(0);
    expect(second).toHaveLength(3);
    for (const answer of second) answer("[]");
    await vi.advanceTimersByTimeAsync(0);
    expect(onSurroundings).toHaveBeenCalledTimes(1);
    expect(onSurroundings).toHaveBeenLastCalledWith(expect.objectContaining({ fullscreen: false }));
    for (const answer of first) answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(onSurroundings).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("tells nothing while its looks fail, so the page stays quiet, and tells once one works", async () => {
  vi.useFakeTimers();
  const onSurroundings = vi.fn();
  let failing = true;
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: {
      request: (command) =>
        failing ? Promise.reject(new Error("no socket")) : Promise.resolve(desktopReply(command)),
      events: () => () => undefined,
    },
    onSurroundings,
  });
  try {
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS * 3);
    expect(onSurroundings).not.toHaveBeenCalled();
    failing = false;
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS);
    expect(onSurroundings).toHaveBeenCalledTimes(1);
    expect(onSurroundings).toHaveBeenLastCalledWith(
      expect.objectContaining({ watched: true, fullscreen: true }),
    );
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("takes a share event heard before the first look over what was followed before it started", async () => {
  const onSurroundings = vi.fn();
  const fake = desktop();
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: fake.hyprland,
    sharing: () => true,
    onSurroundings,
  });
  try {
    fake.emit("screencast>>0,0");
    expect(onSurroundings).not.toHaveBeenCalled();
    // The first look began before the event, so it is dropped; the one the event asked for counts.
    fake.answerAll();
    await vi.waitFor(() => expect(fake.held.length).toBeGreaterThanOrEqual(3));
    expect(onSurroundings).not.toHaveBeenCalled();
    fake.answerAll();
    await vi.waitFor(() => expect(onSurroundings).toHaveBeenCalledTimes(1));
    expect(onSurroundings).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: false }));
  } finally {
    stop();
  }
});

it("takes monitors it can't read as a failed look: no all-clear, and tries again", async () => {
  vi.useFakeTimers();
  const onSurroundings = vi.fn();
  let monitors = "unknown request";
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: {
      request: (command) =>
        Promise.resolve(command === "j/monitors" ? monitors : desktopReply(command)),
      events: () => () => undefined,
    },
    onSurroundings,
  });
  try {
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS * 2);
    expect(onSurroundings).not.toHaveBeenCalled();
    monitors = RECORDING;
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS);
    expect(onSurroundings).toHaveBeenCalledTimes(1);
    expect(onSurroundings).toHaveBeenLastCalledWith(expect.objectContaining({ sharing: true }));
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("drops a look begun before a share event, so its old picture of the monitors can't end the share", async () => {
  vi.useFakeTimers();
  const onSurroundings = vi.fn();
  const fake = desktop();
  const stop = watchAmbient({ ...calmDeps, hyprland: fake.hyprland, onSurroundings });
  const sharing = () => onSurroundings.mock.lastCall?.[0]?.sharing;
  try {
    fake.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(sharing()).toBe(false);

    // A look is under way, reading the monitors from before any share…
    fake.emit("fullscreen>>0");
    await vi.advanceTimersByTimeAsync(200);
    const before = fake.held.splice(0);
    expect(before).toHaveLength(3);
    // …when two shares start and one ends.
    fake.emit("screencast>>1,0");
    fake.emit("screencast>>1,1");
    fake.emit("screencast>>0,0");
    expect(sharing()).toBe(true);
    for (const answer of before) answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(sharing()).toBe(true);

    // The look the events asked for sees the share still copying.
    fake.shown.monitors = RECORDING;
    await vi.advanceTimersByTimeAsync(200);
    fake.answerAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(sharing()).toBe(true);
    // Never a gap: calm at the start, then sharing, and nothing in between.
    expect(onSurroundings.mock.calls.map(([told]) => told.sharing)).toEqual([false, true]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it("keeps quiet through two shares that started after its look until the last one ends", async () => {
  const onSurroundings = vi.fn();
  const fake = desktop();
  fake.shown.monitors = NOT_RECORDING;
  const stop = watchAmbient({ ...calmDeps, hyprland: fake.hyprland, onSurroundings });
  const sharing = () => onSurroundings.mock.lastCall?.[0]?.sharing;
  const look = async () => {
    await vi.waitFor(() => expect(fake.held.length).toBeGreaterThanOrEqual(3));
    fake.answerAll();
    await vi.waitFor(() => expect(fake.held).toHaveLength(0));
  };
  try {
    fake.answerAll();
    await vi.waitFor(() => expect(sharing()).toBe(false));

    fake.emit("screencast>>1,0");
    fake.emit("screencast>>1,1");
    expect(sharing()).toBe(true);
    fake.shown.monitors = RECORDING;
    fake.emit("screencast>>0,0");
    expect(sharing()).toBe(true);
    await look();
    expect(sharing()).toBe(true);

    fake.shown.monitors = NOT_RECORDING;
    fake.emit("screencast>>0,1");
    expect(sharing()).toBe(true);
    await look();
    await vi.waitFor(() => expect(sharing()).toBe(false));
  } finally {
    stop();
  }
});

it("stays quiet when a share's end can't be confirmed, and tries again until it can", async () => {
  vi.useFakeTimers();
  const onSurroundings = vi.fn();
  let failing = false;
  let onLine: ((line: string) => void) | undefined;
  const stop = watchAmbient({
    ...calmDeps,
    hyprland: {
      request: (command) =>
        failing ? Promise.reject(new Error("socket gone")) : Promise.resolve(desktopReply(command)),
      events: (each) => {
        onLine = each;
        return () => undefined;
      },
    },
    onSurroundings,
  });
  const sharing = () => onSurroundings.mock.lastCall?.[0]?.sharing;
  try {
    await vi.advanceTimersByTimeAsync(0);
    onLine?.("screencast>>1,0");
    expect(sharing()).toBe(true);
    failing = true;
    onLine?.("screencast>>0,0");
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS * 3);
    expect(sharing()).toBe(true);
    failing = false;
    await vi.advanceTimersByTimeAsync(RETRY_LOOK_MS);
    expect(sharing()).toBe(false);
  } finally {
    stop();
    vi.useRealTimers();
  }
});
