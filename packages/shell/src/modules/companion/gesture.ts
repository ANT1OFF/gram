/** How long after the person's press a look may still use it. */
export const GESTURE_MS = 2000;

/** What asked for a look: the Look button or the card (`control`), or a message sent with Enter. */
export type LookTrigger = "control" | "message";

type Press = "click" | "enter" | "space" | "other";

const ACCEPTS: Record<LookTrigger, ReadonlySet<Press>> = {
  control: new Set(["click", "enter", "space"]),
  message: new Set(["enter"]),
};

/**
 * The person's own presses in the companion window, as the window's input events report them (a
 * page's scripted events never reach them). A look is allowed only when the person's latest press
 * is the one its trigger needs: a click, Enter or Space for a control, a plain Enter for a
 * message. Any press after it, a typed letter or another click, ends it, and each look uses it up.
 */
export function gestureGate(now: () => number = Date.now) {
  let last: { readonly press: Press; readonly at: number } | undefined;
  return {
    key(input: {
      readonly type: string;
      readonly key: string;
      readonly isAutoRepeat?: boolean;
      readonly shift?: boolean;
      readonly control?: boolean;
      readonly alt?: boolean;
      readonly meta?: boolean;
    }) {
      if (input.type !== "keyDown") return;
      const plain =
        input.isAutoRepeat !== true &&
        input.shift !== true &&
        input.control !== true &&
        input.alt !== true &&
        input.meta !== true;
      const press = !plain
        ? "other"
        : input.key === "Enter"
          ? "enter"
          : input.key === " "
            ? "space"
            : "other";
      last = { press, at: now() };
    },
    mouse(input: { readonly type: string; readonly button?: string }) {
      if (input.type === "mouseDown") last = { press: "other", at: now() };
      else if (input.type === "mouseUp")
        last = {
          press: input.button === "left" || input.button === undefined ? "click" : "other",
          at: now(),
        };
    },
    take(trigger: LookTrigger): boolean {
      const fresh =
        last !== undefined && ACCEPTS[trigger].has(last.press) && now() - last.at <= GESTURE_MS;
      last = undefined;
      return fresh;
    },
  };
}
