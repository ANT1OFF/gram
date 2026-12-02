import { describe, expect, it } from "vitest";

import {
  grimWindowArgs,
  hyprScreenContext,
  isHiddenHyprWindow,
  lastFocused,
  onScreen,
  readAwareness,
  readHidden,
  readLookRequest,
  readScreens,
  readWindows,
} from "./awareness.ts";
import {
  frontWindowOf,
  isHiddenMacWindow,
  readAppInfo,
  readMacWindows,
  readVisibleList,
} from "./awareness-mac.ts";
import { GESTURE_MS, gestureGate } from "./gesture.ts";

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
  stableId: "18000005",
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

  it("is captured as its own surface, so nothing drawn over it is in the picture", () => {
    expect(grimWindowArgs(byAddress("0xf"))).toEqual(["-T", "18000005"]);
    const unnamed = readWindows(JSON.stringify([client({ stableId: "../x" })]))[0]!;
    expect(grimWindowArgs(unnamed)).toBeUndefined();
  });

  it("names no title from a reply that won't parse", () => {
    expect(() => readWindows('[{"title":"Vault: bank')).toThrow("window list couldn't be read");
    expect(() => readWindows('[{"title":"Vault: bank')).not.toThrow(/Vault/);
  });
});

describe("the hidden list, for what the person is in and what is captured", () => {
  const bitwarden = readWindows(
    JSON.stringify([client({ class: "com.bitwarden.desktop", title: "My vault" })]),
  )[0]!;

  it("matches an entry by the app's full id as well as its short name", () => {
    expect(isHiddenHyprWindow(bitwarden, ["com.bitwarden.desktop"])).toBe(true);
    expect(hyprScreenContext(bitwarden, ["com.bitwarden.desktop"])).toEqual({
      app: "Desktop",
      hidden: true,
    });
    expect(hyprScreenContext(byAddress("0xf"), ["Nettbank"])).toEqual({
      app: "Firefox",
      title: "PR #1188",
    });
  });
});

describe("a look the page asks for", () => {
  it("needs the person's own press or Enter just before, used once", () => {
    let now = 1000;
    const gate = gestureGate(() => now);
    expect(gate.take()).toBe(false);
    gate.key({ type: "keyDown", key: "a" });
    expect(gate.take()).toBe(false);
    gate.key({ type: "keyDown", key: "Enter" });
    expect(gate.take()).toBe(true);
    expect(gate.take()).toBe(false);
    gate.mouse({ type: "mouseUp" });
    now += GESTURE_MS + 1;
    expect(gate.take()).toBe(false);
    gate.key({ type: "keyDown", key: "Enter", isAutoRepeat: true });
    expect(gate.take()).toBe(false);
  });
});

describe("what a companion page may ask for", () => {
  it("is a bounded list of names", () => {
    expect(readHidden(["1Password"])).toEqual(["1Password"]);
    expect(readHidden(["x".repeat(121)])).toBeUndefined();
    expect(readHidden([1])).toBeUndefined();
    expect(readHidden(Array.from({ length: 201 }, () => "a"))).toBeUndefined();
    expect(readLookRequest(undefined)).toEqual({});
    expect(readLookRequest({ expect: "Firefox — PR" })).toEqual({ expect: "Firefox — PR" });
    expect(readLookRequest({ expect: 1 })).toBeUndefined();
    expect(readAwareness({ ambient: true, look: "ask", hidden: [] })).toEqual({
      ambient: true,
      look: "ask",
      hidden: [],
    });
    expect(readAwareness({ ambient: true, look: "always", hidden: [] })).toBeUndefined();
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

  it("finds the app's front window and applies title entries to it", () => {
    const listed = readMacWindows(
      JSON.stringify([
        [7, 99, "Gram", "Gram companion", 0],
        [3, 412, "Safari", null, 25],
        [5, 412, "Safari", "DNB Nettbank", 0],
        [6, 412, "Safari", "Docs", 0],
      ]),
    );
    const front = frontWindowOf(listed, 412);
    expect(front?.id).toBe(5);
    expect(isHiddenMacWindow(front!, "Safari", ["Nettbank"])).toBe(true);
    expect(isHiddenMacWindow(listed[3]!, "Safari", ["Nettbank"])).toBe(false);
    expect(readMacWindows("not json")).toEqual([]);
  });
});
