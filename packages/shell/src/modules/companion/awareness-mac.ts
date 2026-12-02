import { execFile } from "node:child_process";

import { isHiddenWindow, screenContextOf, type ScreenContext } from "@gram/contracts";
import type { CompanionLook } from "@gram/contracts/desktop-bridge";
import { desktopCapturer, screen, systemPreferences, type BrowserWindow } from "electron";

const LSAPPINFO_TIMEOUT_MS = 1500;

const lsappinfo = (args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile("lsappinfo", [...args], { timeout: LSAPPINFO_TIMEOUT_MS }, (error, stdout) => {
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

const frontmost = async (): Promise<string | undefined> => {
  for (const asn of readVisibleList(await lsappinfo(["visibleProcessList"])).slice(0, 8)) {
    const [name, pid] = await Promise.all([
      lsappinfo(["info", "-only", "name", asn]),
      lsappinfo(["info", "-only", "pid", asn]),
    ]);
    const info = readAppInfo(`${name}\n${pid}`);
    if (info !== undefined && info.pid !== process.pid && info.name !== "") return info.name;
  }
  return undefined;
};

/**
 * What the companion knows and captures of the person's screen on macOS. The frontmost app comes
 * from Launch Services, which needs no permission; window titles would need Screen Recording, so
 * only the app is named. A picture needs Screen Recording and is of the whole display, with the
 * companion's window kept out of it by content protection.
 */
export function macAwareness(window: () => BrowserWindow | undefined) {
  return {
    async focused(hidden: readonly string[]): Promise<ScreenContext | undefined> {
      const app = await frontmost().catch(() => undefined);
      return app === undefined ? undefined : screenContextOf({ app }, hidden);
    },

    async look(hidden: readonly string[]): Promise<CompanionLook> {
      const app = await frontmost().catch(() => undefined);
      if (app === undefined) return { ok: false, reason: "none" };
      if (isHiddenWindow({ app }, hidden)) return { ok: false, reason: "hidden" };
      const access = systemPreferences.getMediaAccessStatus("screen");
      if (access === "denied" || access === "restricted")
        return { ok: false, reason: "permission" };
      const own = window();
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      own?.setContentProtection(true);
      try {
        const sources = await desktopCapturer.getSources({
          types: ["screen"],
          thumbnailSize: {
            width: Math.round(display.size.width * display.scaleFactor),
            height: Math.round(display.size.height * display.scaleFactor),
          },
        });
        const source = sources.find((each) => each.display_id === String(display.id)) ?? sources[0];
        if (source === undefined || source.thumbnail.isEmpty())
          return { ok: false, reason: "failed" };
        return { ok: true, png: new Uint8Array(source.thumbnail.toPNG()), app };
      } catch {
        return { ok: false, reason: "failed" };
      } finally {
        if (own !== undefined && !own.isDestroyed()) own.setContentProtection(false);
      }
    },
  };
}
