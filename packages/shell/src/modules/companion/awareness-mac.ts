import { execFile } from "node:child_process";

import { isHiddenWindow, screenContextOf, screenLabel, type ScreenContext } from "@gram/contracts";
import type { CompanionLook } from "@gram/contracts/desktop-bridge";
import { desktopCapturer, systemPreferences } from "electron";

const READ_TIMEOUT_MS = 1500;

const run = (file: string, args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: READ_TIMEOUT_MS }, (error, stdout) => {
      if (error !== null) reject(error);
      else resolve(String(stdout));
    });
  });

/** The apps `lsappinfo visibleProcessList` names, frontmost first. */
export const readVisibleList = (text: string): readonly string[] =>
  [...text.matchAll(/ASN:0x[0-9a-f]+-0x[0-9a-f]+:?/gi)].map((match) => match[0].replace(/:$/, ""));

/** The name and pid in `lsappinfo info -only name` and `-only pid` answers. */
export const readAppInfo = (
  text: string,
): { readonly name: string; readonly pid: number } | undefined => {
  const name = /"(?:LSDisplayName|name)"="([^"]*)"/.exec(text)?.[1];
  const pid = Number(/"pid"=(\d+)/.exec(text)?.[1]);
  return name === undefined || !Number.isInteger(pid) ? undefined : { name, pid };
};

const frontmost = async (): Promise<
  { readonly name: string; readonly pid: number } | undefined
> => {
  for (const asn of readVisibleList(await run("lsappinfo", ["visibleProcessList"])).slice(0, 8)) {
    const [name, pid] = await Promise.all([
      run("lsappinfo", ["info", "-only", "name", asn]),
      run("lsappinfo", ["info", "-only", "pid", asn]),
    ]);
    const info = readAppInfo(`${name}\n${pid}`);
    if (info !== undefined && info.pid !== process.pid && info.name !== "") return info;
  }
  return undefined;
};

/** A window as the window server lists it, front to back. */
export interface MacWindow {
  readonly id: number;
  readonly pid: number;
  readonly owner: string;
  /** Only with Screen Recording permission. */
  readonly title: string | undefined;
  readonly layer: number;
}

const WINDOW_LIST = `ObjC.import("CoreGraphics");
const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(
  $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID)));
JSON.stringify((list || []).map((w) => [w.kCGWindowNumber, w.kCGWindowOwnerPID,
  w.kCGWindowOwnerName, w.kCGWindowName, w.kCGWindowLayer]));`;

/** The on-screen windows in `CGWindowListCopyWindowInfo`'s answer, front to back. */
export const readMacWindows = (json: string): readonly MacWindow[] => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): MacWindow[] => {
    if (!Array.isArray(entry)) return [];
    const [id, pid, owner, title, layer] = entry as unknown[];
    return typeof id === "number" &&
      typeof pid === "number" &&
      typeof owner === "string" &&
      typeof layer === "number"
      ? [{ id, pid, owner, title: typeof title === "string" ? title : undefined, layer }]
      : [];
  });
};

/** The front window of the app at `pid`: its topmost ordinary (layer 0) window on screen. */
export const frontWindowOf = (windows: readonly MacWindow[], pid: number): MacWindow | undefined =>
  windows.find((each) => each.pid === pid && each.layer === 0);

/** Whether `window` is on the hidden list by its app or its title. */
export const isHiddenMacWindow = (
  window: MacWindow,
  app: string,
  hidden: readonly string[],
): boolean =>
  isHiddenWindow({ app, title: window.title }, hidden) ||
  isHiddenWindow({ app: window.owner }, hidden);

/**
 * The window server gives every window a title key once titles may be read, empty or not; with
 * none, an entry meant for a title can't be checked, so a look is refused rather than risked.
 */
export const titleUnread = (window: MacWindow, hidden: readonly string[]): boolean =>
  window.title === undefined && hidden.some((entry) => /[\p{L}\p{N}]/u.test(entry));

const front = async () => {
  const app = await frontmost();
  if (app === undefined) return undefined;
  const windows = readMacWindows(
    await run("osascript", ["-l", "JavaScript", "-e", WINDOW_LIST]).catch(() => "[]"),
  );
  return { app, window: frontWindowOf(windows, app.pid) };
};

const contextOf = (
  app: string,
  window: MacWindow | undefined,
  hidden: readonly string[],
): ScreenContext | undefined => {
  const screen = screenContextOf({ app, title: window?.title }, hidden);
  return screen !== undefined && window !== undefined && isHiddenMacWindow(window, app, hidden)
    ? { app: screen.app, hidden: true }
    : screen;
};

/**
 * What the companion knows and captures of the person's screen on macOS. The frontmost app comes
 * from Launch Services, its front window from the window server; titles need Screen Recording.
 * A picture is of that one window, which needs Screen Recording too, so the companion and any
 * window over it are never in it.
 */
export function macAwareness() {
  return {
    async focused(hidden: readonly string[]): Promise<ScreenContext | undefined> {
      const found = await front().catch(() => undefined);
      return found === undefined ? undefined : contextOf(found.app.name, found.window, hidden);
    },

    async look(hidden: readonly string[], expect?: string): Promise<CompanionLook> {
      const access = systemPreferences.getMediaAccessStatus("screen");
      if (access === "denied" || access === "restricted")
        return { ok: false, reason: "permission" };
      const found = await front().catch(() => undefined);
      if (found === undefined) return { ok: false, reason: "none" };
      const { app, window } = found;
      if (window === undefined) return { ok: false, reason: "offscreen" };
      if (isHiddenMacWindow(window, app.name, hidden)) return { ok: false, reason: "hidden" };
      if (titleUnread(window, hidden)) return { ok: false, reason: "permission" };
      const screen = contextOf(app.name, window, hidden);
      if (screen === undefined) return { ok: false, reason: "none" };
      if (expect !== undefined && screenLabel(screen) !== expect)
        return { ok: false, reason: "changed" };
      try {
        const sources = await desktopCapturer.getSources({
          types: ["window"],
          thumbnailSize: { width: 3840, height: 2400 },
          fetchWindowIcons: false,
        });
        const source = sources.find((each) => each.id.startsWith(`window:${window.id}:`));
        if (source === undefined || source.thumbnail.isEmpty())
          return { ok: false, reason: "failed" };
        return {
          ok: true,
          png: new Uint8Array(source.thumbnail.toPNG()),
          app: screen.app,
          ...(screen.title === undefined ? {} : { title: screen.title }),
        };
      } catch {
        return { ok: false, reason: "failed" };
      }
    },
  };
}
