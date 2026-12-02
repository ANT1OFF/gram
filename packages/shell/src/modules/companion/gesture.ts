/** How long after the person's press or Enter a look may still use it. */
export const GESTURE_MS = 5000;

/**
 * The person's own presses and Enter keys in the companion window, as the window's input events
 * report them (a page's scripted events never reach them). Each look takes one; a look with none
 * in the last `GESTURE_MS` is refused, so the page alone can't take a picture.
 */
export function gestureGate(now: () => number = Date.now) {
  let last: number | undefined;
  return {
    key(input: { readonly type: string; readonly key: string; readonly isAutoRepeat?: boolean }) {
      if (input.type === "keyDown" && input.key === "Enter" && input.isAutoRepeat !== true)
        last = now();
    },
    mouse(input: { readonly type: string }) {
      if (input.type === "mouseUp") last = now();
    },
    take(): boolean {
      const fresh = last !== undefined && now() - last <= GESTURE_MS;
      last = undefined;
      return fresh;
    },
  };
}
