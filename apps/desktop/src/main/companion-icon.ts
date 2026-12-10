import { existsSync } from "node:fs";
import { join } from "node:path";

import { APP_ICONS } from "@gram/contracts/desktop-bridge";
import { nativeImage, type NativeImage } from "electron";

/**
 * The companion's own icon files, which generate-icon.mjs writes beside Gram's app icons: a 512 px
 * PNG for the window, tray and launcher, an ICO for Windows' taskbar group, and a black template
 * for macOS's menu bar (its @2x beside it).
 */
export const companionIconFiles = (dir: string) => ({
  png: join(dir, "companion.png"),
  ico: join(dir, "companion.ico"),
  template: join(dir, "companionTemplate.png"),
  gram: join(dir, `${APP_ICONS[0]}.png`),
});

/**
 * Which file the companion's tray icon comes from on `platform`: the menu-bar template on macOS,
 * else its own icon, and Gram's when the companion's is missing.
 */
export function companionTrayIconFile(
  platform: NodeJS.Platform,
  dir: string,
  exists: (path: string) => boolean = existsSync,
): { readonly path: string; readonly template: boolean } {
  const files = companionIconFiles(dir);
  if (platform === "darwin" && exists(files.template))
    return { path: files.template, template: true };
  return { path: exists(files.png) ? files.png : files.gram, template: false };
}

/** The companion's icon for its window, launcher entry and taskbar, or Gram's when it is missing. */
export const companionIconPath = (dir: string, exists: (path: string) => boolean = existsSync) => {
  const files = companionIconFiles(dir);
  return exists(files.png) ? files.png : files.gram;
};

/** The companion's tray icon for `platform`, at `size` points. */
export function companionTrayImage(
  platform: NodeJS.Platform,
  dir: string,
  size: number,
): NativeImage {
  const file = companionTrayIconFile(platform, dir);
  const image = nativeImage.createFromPath(file.path);
  if (image.isEmpty()) return image;
  if (file.template) {
    image.setTemplateImage(true);
    return image;
  }
  return image.resize({ width: size, height: size, quality: "best" });
}
