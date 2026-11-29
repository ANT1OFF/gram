/** The launch flag a "Gram companion" launcher entry passes: open the companion. */
export const COMPANION_LAUNCH_FLAG = "--companion";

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

const quote = (arg: string): string =>
  /^[\w./:=@-]+$/u.test(arg) ? arg : `"${arg.replaceAll(/(["`$\\])/gu, "\\$1")}"`;

/** The `gram-companion.desktop` launcher entry: its own name, icon and window class. */
export function companionDesktopEntry(command: readonly string[], icon: string): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Gram companion",
    "Comment=The Gram companion beside your desktop",
    `Exec=${[...command, COMPANION_LAUNCH_FLAG].map(quote).join(" ")}`,
    `Icon=${icon}`,
    "StartupWMClass=gram-companion",
    "Categories=Development;",
    "Terminal=false",
    "",
  ].join("\n");
}
