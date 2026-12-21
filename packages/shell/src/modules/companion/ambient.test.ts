import { expect, it, vi } from "vitest";

import { NEAR_POLL_MS, REST_MS, watchAmbient } from "./ambient.ts";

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
