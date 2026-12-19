import { describe, expect, it } from "vitest";

import { acceleratorFrom, acceleratorLabel } from "./companion-keys";

const press = (
  code: string,
  mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean },
) => ({
  code,
  ctrlKey: mods.ctrl === true,
  altKey: mods.alt === true,
  shiftKey: mods.shift === true,
  metaKey: mods.meta === true,
});

describe("global key capture", () => {
  it("spells a press as an Electron accelerator", () => {
    expect(acceleratorFrom(press("Space", { ctrl: true, alt: true }), false)).toBe(
      "Control+Alt+Space",
    );
    expect(acceleratorFrom(press("KeyV", { meta: true, shift: true }), true)).toBe(
      "Command+Shift+V",
    );
    expect(acceleratorFrom(press("Digit6", { ctrl: true }), false)).toBe("Control+6");
  });

  it("refuses a key without Control, Alt or the command key, and lone modifiers", () => {
    expect(acceleratorFrom(press("KeyV", {}), false)).toBeUndefined();
    expect(acceleratorFrom(press("KeyV", { shift: true }), false)).toBeUndefined();
    expect(acceleratorFrom(press("ControlLeft", { ctrl: true }), false)).toBeUndefined();
  });

  it("shows macOS symbols", () => {
    expect(acceleratorLabel("Control+Alt+Space", true)).toBe("⌃⌥Space");
    expect(acceleratorLabel("Control+Alt+Space", false)).toBe("Control+Alt+Space");
  });
});
