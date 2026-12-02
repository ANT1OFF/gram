import { describe, expect, it } from "vitest";

import {
  captureTarget,
  grimGeometry,
  lastFocused,
  onScreen,
  readHidden,
  readLookRequest,
  readScreens,
  readWindows,
  seeThroughDispatches,
} from "./awareness.ts";
import { readAppInfo, readVisibleList } from "./awareness-mac.ts";

const client = (over: Record<string, unknown>) => ({
  address: "0x1",
  pid: 10,
  class: "firefox",
  title: "PR #1188",
  at: [0, 0],
  size: [800, 600],
  workspace: { id: 1, name: "1" },
  monitor: 0,
  focusHistoryID: 1,
  mapped: true,
  hidden: false,
  ...over,
});

const windows = readWindows(
  JSON.stringify([
    client({ address: "0xc", pid: 99, class: "Gram", title: "Gram companion", focusHistoryID: 0 }),
    client({ address: "0xf", focusHistoryID: 1 }),
    client({ address: "0xt", class: "kitty", title: "vim", focusHistoryID: 2 }),
    client({ address: "0xs", class: "1Password", workspace: { id: 4 }, focusHistoryID: 3 }),
  ]),
);
const screens = readScreens(
  JSON.stringify([
    {
      id: 0,
      name: "DP-1",
      x: 0,
      y: 0,
      width: 3840,
      height: 2160,
      scale: 2,
      activeWorkspace: { id: 1 },
      specialWorkspace: { id: 0 },
    },
  ]),
);

const byAddress = (address: string) => windows.find((each) => each.address === address)!;

describe("the window the person is in", () => {
  it("is the one focused just before the companion, never the companion", () => {
    expect(lastFocused(windows, "0xc")?.address).toBe("0xf");
    expect(lastFocused(windows, undefined)?.address).toBe("0xc");
  });

  it("is on screen only on a workspace a monitor shows", () => {
    expect(onScreen(byAddress("0xf"), screens)).toBe(true);
    expect(onScreen(byAddress("0xs"), screens)).toBe(false);
  });

  it("is captured by its own box, or its monitor's in layout pixels", () => {
    const firefox = windows.find((each) => each.address === "0xf")!;
    expect(grimGeometry(captureTarget(firefox, screens, false)!.box)).toBe("0,0 800x600");
    expect(captureTarget(firefox, screens, true)).toEqual({
      box: { x: 0, y: 0, width: 1920, height: 1080 },
      output: "DP-1",
    });
  });
});

describe("keeping the companion out of the picture", () => {
  it("makes it see-through with the opacity Hyprland 0.56 honours, and opaque after", () => {
    const hide = seeThroughDispatches("0xc", true);
    expect(hide.every((each) => each.includes('window = "address:0xc"'))).toBe(true);
    expect(hide).toContain(
      'dispatch hl.dsp.window.set_prop({ prop = "opacity", value = "0", window = "address:0xc" })',
    );
    expect(hide.some((each) => each.includes('"alpha"'))).toBe(false);
    expect(seeThroughDispatches("0xc", false)).toContain(
      'dispatch hl.dsp.window.set_prop({ prop = "opacity", value = "1", window = "address:0xc" })',
    );
  });
});

describe("what a companion page may ask for", () => {
  it("is a bounded list of names", () => {
    expect(readHidden(["1Password"])).toEqual(["1Password"]);
    expect(readHidden(["x".repeat(121)])).toBeUndefined();
    expect(readHidden([1])).toBeUndefined();
    expect(readHidden(Array.from({ length: 201 }, () => "a"))).toBeUndefined();
    expect(readLookRequest({ hidden: [], whole: "yes" })).toBeUndefined();
    expect(readLookRequest({ hidden: [] })).toEqual({ hidden: [], whole: false });
  });
});

describe("macOS's frontmost app", () => {
  it("reads Launch Services' answers", () => {
    expect(
      readVisibleList('"LSVisibleApplicationList"=[ "ASN:0x0-0x1a01a:", "ASN:0x0-0x2b02b:" ]'),
    ).toEqual(["ASN:0x0-0x1a01a", "ASN:0x0-0x2b02b"]);
    expect(readAppInfo('"LSDisplayName"="Safari"\n"pid"=412')).toEqual({
      name: "Safari",
      pid: 412,
    });
    expect(readAppInfo('"pid"=412')).toBeUndefined();
  });
});
