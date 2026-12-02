import { readdirSync } from "node:fs";
import { join } from "node:path";

import { app } from "electron";

import type { DesktopBridge } from "@gram/contracts";

/** The terminal emulator the packaged web app ships, "" when it ships none; undefined in dev. */
export const emulatorAsset = (): string | undefined => {
  if (!app.isPackaged) return undefined;
  const name = readdirSync(join(process.resourcesPath, "web", "assets")).find((file) =>
    /^ghostty-vt-.+\.wasm$/.test(file),
  );
  return name === undefined ? "" : `/assets/${name}`;
};

/** Runs in the smoke window's page: what is wrong with it, or "" when nothing is. */
export const smokeProbe = async (asset: string | undefined): Promise<string> => {
  if (document.getElementById("root") === null) return "the page has no #root";
  try {
    const bridge = (window as Window & { gram?: DesktopBridge }).gram;
    if (bridge === undefined) return "the page has no desktop bridge";
    const [automatic, native, tray] = await Promise.all([
      bridge.updates.autoCheck(),
      bridge.updates.native?.state(),
      bridge.keepInTray?.get(),
    ]);
    if (automatic !== false || native !== null || tray !== false)
      return "the smoke bridge didn't report updates and tray unavailable";
    if (asset === undefined) return "";
    if (asset === "") return "the web app ships no terminal emulator (ghostty-vt-*.wasm)";
    const response = await fetch(asset);
    if (!response.ok) return `the terminal emulator answered HTTP ${response.status}`;
    await WebAssembly.compile(await response.arrayBuffer());
    return "";
  } catch (error) {
    return `the smoke bridge or terminal emulator failed: ${String(error)}`;
  }
};
