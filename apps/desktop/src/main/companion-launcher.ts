import { join } from "node:path";

import { isCompanionCommand, type CompanionCommand } from "@gram/contracts/desktop-bridge";

/**
 * The AppImage this process runs from, or `undefined`. `APPIMAGE` is inherited by everything an
 * AppImage starts, so it counts only when this binary sits inside the AppImage's own mount.
 */
export function ownAppImage(
  env: Readonly<Record<string, string | undefined>>,
  execPath: string,
): string | undefined {
  const appImage = env["APPIMAGE"];
  const appDir = env["APPDIR"];
  if (appImage === undefined || appDir === undefined || appDir === "") return undefined;
  const mount = appDir.endsWith("/") ? appDir : `${appDir}/`;
  return execPath.startsWith(mount) ? appImage : undefined;
}

/**
 * Whether this launch may write the user's companion launcher: a packaged app that isn't a smoke
 * or journey run, or one told to by `GRAM_COMPANION_LAUNCHER=1`. A dev build, a worktree run, an
 * isolated instance or a test never rewrites the launcher the person clicks.
 */
export function writesLauncher(options: {
  readonly packaged: boolean;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
}): boolean {
  if (options.argv.includes("--smoke") || options.argv.includes("--journey")) return false;
  return options.packaged || options.env["GRAM_COMPANION_LAUNCHER"] === "1";
}

/** The launch flag a "Gram companion" launcher entry passes: open the companion. */
export const COMPANION_LAUNCH_FLAG = "--companion";

/**
 * What a launch asks of the companion: `--companion` opens it, `--companion=summon` (or `talk`,
 * `talk-start`, `talk-stop`) is a key bound in the desktop's own shortcut settings. `undefined`
 * when the launch doesn't name the companion or names a command it doesn't know.
 */
export function companionLaunch(
  argv: readonly string[],
): { readonly command?: CompanionCommand } | undefined {
  for (const arg of argv) {
    if (arg === COMPANION_LAUNCH_FLAG) return {};
    if (!arg.startsWith(`${COMPANION_LAUNCH_FLAG}=`)) continue;
    const command = arg.slice(COMPANION_LAUNCH_FLAG.length + 1);
    return isCompanionCommand(command) ? { command } : undefined;
  }
  return undefined;
}

/**
 * How to launch the app again from a launcher: the packaged binary (the AppImage itself when it
 * runs from one), or in development the Electron binary with the app's folder and the switches it
 * was started with. Never the launch's own data, such as a boot URL.
 */
export function relaunchCommand(options: {
  readonly execPath: string;
  readonly argv: readonly string[];
  readonly packaged: boolean;
  readonly appPath: string;
  readonly appImage: string | undefined;
  /** The app's own profile, which the launch names so it reaches this app, not a default one. */
  readonly userData: string;
}): readonly string[] {
  const profile = `--user-data-dir=${options.userData}`;
  if (options.packaged) return [options.appImage ?? options.execPath, profile];
  const switches = options.argv
    .slice(1)
    .filter(
      (arg) =>
        arg.startsWith("--ozone-platform") ||
        arg.startsWith("--enable-features") ||
        arg.startsWith("--disable-features"),
    );
  return [options.execPath, options.appPath, profile, ...switches];
}

const hasControl = (text: string): boolean =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

const execArg = (arg: string): string => {
  if (hasControl(arg)) throw new Error("a launcher argument has a control character");
  const percent = arg.replaceAll("%", "%%");
  const quoted = /^[\w./:=@%+-]+$/u.test(percent)
    ? percent
    : `"${percent.replaceAll(/(["`$\\])/gu, "\\$1")}"`;
  return quoted.replaceAll("\\", "\\\\");
};

/** Where the launcher entry's icon is kept, under the data home rather than inside the app. */
export const launcherIconPath = (dataHome: string): string =>
  join(dataHome, "icons", "hicolor", "512x512", "apps", "gram-companion.png");

/**
 * The `gram-companion.desktop` launcher entry: its own name, icon and window class. Throws when an
 * argument has a control character, which could add keys of its own to the entry.
 */
export function companionDesktopEntry(command: readonly string[], icon: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Gram companion",
    "Comment=The Gram companion beside your desktop",
    `Exec=${[...command, COMPANION_LAUNCH_FLAG].map(execArg).join(" ")}`,
    `Icon=${hasControl(icon) ? "" : icon}`,
    "StartupWMClass=gram-companion",
    "Categories=Development;",
    "Terminal=false",
    "",
  ].join("\n");
}

/**
 * A Windows command line for the same launch: each argument quoted, with a backslash run before a
 * quote doubled and the quote escaped, as CommandLineToArgvW reads it.
 */
export function windowsCommandLine(command: readonly string[]): string {
  return [...command, COMPANION_LAUNCH_FLAG]
    .map((arg) => {
      if (hasControl(arg)) throw new Error("a launcher argument has a control character");
      const escaped = arg
        .replaceAll(/(\\*)"/gu, (_all, slashes: string) => `${slashes}${slashes}\\"`)
        .replace(/(\\+)$/u, "$1$1");
      return `"${escaped}"`;
    })
    .join(" ");
}
