/** What the companion's window and tray do differently on each desktop. */
export interface CompanionPlatform {
  /**
   * Shown in the taskbar as an app of its own. On Windows that is a taskbar group of its own
   * (`appId`); on Linux the companion's own process already is one; macOS has one Dock icon per
   * process, so it stays the app's.
   */
  readonly taskbar: boolean;
  /** Windows' taskbar group and relaunch entry for the companion window. */
  readonly appId?: string;
  /**
   * Shown over every Space and over full-screen apps (macOS), without changing the process's type:
   * the default way hides the app's Dock icon for a moment each time.
   */
  readonly allSpaces?: {
    readonly visibleOnFullScreen: true;
    readonly skipTransformProcessType: true;
  };
  /** The tray icon's size in points: macOS's menu bar takes 16 to 22, others a larger image. */
  readonly trayIconSize: number;
  /** The companion runs in a process of its own, with its own app id and launcher entry. */
  readonly ownProcess: boolean;
}

export const COMPANION_APP_ID = "dev.gram.companion";

export function companionPlatform(platform: NodeJS.Platform): CompanionPlatform {
  switch (platform) {
    case "darwin":
      return {
        taskbar: false,
        allSpaces: { visibleOnFullScreen: true, skipTransformProcessType: true },
        trayIconSize: 18,
        ownProcess: false,
      };
    case "win32":
      return { taskbar: true, appId: COMPANION_APP_ID, trayIconSize: 32, ownProcess: false };
    default:
      return { taskbar: false, trayIconSize: 32, ownProcess: platform === "linux" };
  }
}
