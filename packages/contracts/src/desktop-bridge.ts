import type { DesktopWindows } from "./app-windows.ts";
import type { CompanionLookMode, ScreenContext } from "./companion-awareness.ts";
import type { DeviceRefusalReason, SignedTurnGrant } from "./device.ts";
import type { DesktopPreview } from "./preview.ts";
import type { DesktopPages } from "./page-url.ts";
import type { UpdateChannel } from "./settings.ts";
import type { DesktopSpeech } from "./speech-bridge.ts";
import type { TrayAction, TrayMenu } from "./tray-menu.ts";

export * from "./tray-menu.ts";

/**
 * The app icons Settings offers, in its order. The first is the one the app ships with; the others
 * replace it in the Dock or taskbar while Gram runs.
 */
export const APP_ICONS = ["gift", "fanout", "blade", "glass"] as const;

export type AppIconId = (typeof APP_ICONS)[number];

export const isAppIconId = (value: unknown): value is AppIconId =>
  typeof value === "string" && (APP_ICONS as readonly string[]).includes(value);

/** One step of window zoom. */
export type WindowZoomStep = "in" | "out" | "reset";

/** A menu command the desktop shell forwards to the focused window. */
/** `closePane` empties the focused pane; `closeThread` asks to close its thread. */
export type DesktopMenuAction =
  | "closePane"
  | "closeThread"
  | "closeAllThreads"
  | "newWindow"
  | "newThread"
  | "palette"
  | "settings"
  | "whatsNew"
  | "shortcuts"
  | "openLogsFolder"
  | "copyDiagnostics"
  | "reportIssue";

/** The shortcuts the desktop menu shows and answers to, by keyboard catalog id. */
export const MENU_SHORTCUT_IDS = [
  "settings.open",
  "thread.new",
  "window.new",
  "pane.close",
  "thread.close",
  "palette.open",
  "overlay.shortcutsAnywhere",
] as const;

export type MenuShortcutId = (typeof MENU_SHORTCUT_IDS)[number];

/** Each menu shortcut's effective keys (`mod+shift+n`), or `null` when the user turned it off. */
export type MenuShortcuts = Readonly<Partial<Record<MenuShortcutId, string | null>>>;

export interface DesktopNotification {
  readonly title: string;
  readonly body: string;
  /** Echoed back through `onNotificationClick` when the user clicks the notification. */
  readonly threadId?: string;
  /**
   * An ask's notification: echoed back through `onNotificationAction`, never through
   * `onNotificationClick`. One live notification per id; showing an id again replaces it.
   */
  readonly id?: string;
  /** A line under the title, on macOS. */
  readonly subtitle?: string;
  /**
   * Buttons that answer (`NOTICE_ACTIONS`), before an Open the shell adds. The shell drops them
   * unless the body is shown whole (`noticeBodyFits`), and on platforms without buttons.
   */
  readonly actions?: readonly string[];
}

/** What the user did with an ask's notification: one of its `actions` by index, or opened it. */
export interface DesktopNotificationAction {
  readonly id: string;
  readonly action: number | "open";
}

export interface TitleBarTheme {
  /** `#rrggbb` (or `#rgb` / `#rrggbbaa`) window and title-bar background. */
  readonly background: string;
  /** Colour of the Windows caption buttons. */
  readonly foreground: string;
  /** Drives native controls and `prefers-color-scheme`. */
  readonly mode: "light" | "dark" | "system";
}

/** How a release relates to the running version; an older pick is an explicit downgrade. */
export type ReleaseRelation = "newer" | "older" | "current";

/** One installable release of the channel: a version-picker row. */
export interface ReleaseInfo {
  /** Main-issued short-lived install capability, where the updater issues one. */
  readonly installId?: string;
  readonly tag: string;
  readonly version: string;
  readonly prerelease: boolean;
  readonly relation: ReleaseRelation;
  /** Display-only metadata from the authenticated release, never installation authority. */
  readonly notes?: string;
  readonly htmlUrl?: string;
  readonly sourceCommit?: string;
  /** A Developer ID signed, notarized macOS build this app verifies against its publisher's team. */
  readonly signed?: true;
}

export interface UpdateCheck {
  readonly installId?: string;
  /** Epoch ms when the release check finished (including failure); cached answers retain it. */
  readonly checkedAt?: number;
  readonly available: boolean;
  /** `gh` is missing, logged out or failed: the feature is silently off. */
  readonly unavailable?: true;
  /** With `unavailable`: Gram has no releases repo yet, so nothing was checked. */
  readonly noReleaseChannel?: true;
  /**
   * With `unavailable`: what to do about it, in the release source's words. Absent, the source is
   * the desktop's `gh`, and the page says what that needs.
   */
  readonly unavailableMessage?: string;
  readonly currentVersion: string;
  /** True only where the current build can safely self-install. */
  readonly canSelfInstall: boolean;
  /** The requested channel when reported; older/unavailable checks may omit it. */
  readonly channel?: UpdateChannel;
  readonly latestVersion?: string;
  readonly tag?: string;
  /** The latest release is Developer ID signed; see `ReleaseInfo.signed`. */
  readonly signed?: true;
  /** The release page; empty on self-install builds, which never open it. */
  readonly htmlUrl?: string;
  /** The channel's installable releases, newest first, present even when nothing is newer. */
  readonly releases?: readonly ReleaseInfo[];
}

/** What an update needs from the old server's stop before main may kill the rest of it. */
export type UpdateEssential = "sessions" | "agents" | "database";

/** The agent session whose end failed an update's `agents` essential. */
export interface UnclosedSession {
  readonly threadId?: string;
  /**
   * `midTurn`: its process ended with a turn still under way; `signalled`: a signal ended it before
   * it closed by itself; `code`: it exited by itself, with an error; `running`: it hadn't exited.
   */
  readonly how: "midTurn" | "signalled" | "code" | "running";
  /** Its exit code, when it gave one. */
  readonly code?: number;
}

/**
 * How the old server stopped for an update: its whole teardown finished (`clean`); its essentials
 * were attested and the rest of its process tree was killed, none of it surviving (`forced`, with
 * the executable names killed and the handle kinds its teardown still waited on); or the update was
 * refused before the bundle was touched (`refused`, with the essential that failed, `survivor`
 * for a process the kill left, `unverified` when the tree couldn't be read, `teardown` for any
 * other incomplete stop).
 */
export type UpdateTeardown =
  | { readonly path: "clean" }
  | {
      readonly path: "forced";
      readonly killed: number;
      readonly names: ReadonlyArray<string>;
      readonly waitingOn: Readonly<Record<string, number>>;
    }
  | {
      readonly path: "refused";
      readonly reason: UpdateEssential | "survivor" | "unverified" | "teardown";
    };

/**
 * What the user asked to install: a `ReleaseInfo.tag` from a check of `channel`, and whether they
 * chose it as a downgrade. The desktop shell re-checks all three before downloading anything.
 */
export interface UpdateInstallIntent {
  readonly installId?: string;
  readonly channel: UpdateChannel;
  readonly tag: string;
  /** The user picked an older release than the running one, as a downgrade. */
  readonly downgrade: boolean;
}

/** `updating: true` means the installer is verified and launched; the app is about to exit. */
export type UpdateInstallResult =
  | { readonly updating: true }
  | { readonly updating: false; readonly error: string };

export interface UpdateProgress {
  readonly stage: "downloading" | "verifying" | "installing" | "failed";
  readonly tag: string;
  readonly error?: string;
}

/**
 * Where a signed install's update stands, from Electron's updater (Squirrel.Mac): `idle` before
 * the first check, `ready` once the download is verified and a restart installs it, `installing`
 * while Gram stops for it.
 */
export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

/** Which step an `error` came from, so a retry knows what to do again. */
export type AppUpdateErrorStep = "check" | "download" | "install";

/** An update the last restart was for that didn't land: the app came back on the old version. */
export interface AppUpdateNotApplied {
  readonly version: string;
  /** What went wrong, or where its log is, in words. */
  readonly reason: string;
}

/**
 * Where this install's updater reads releases. `public` reads `repo` anonymously (a signed Mac's
 * Electron updater), `private` with the user's own `gh` login (the `gh` updater). `repo` is null
 * when the build has no release channel.
 */
export interface UpdateSource {
  readonly repo: string | null;
  readonly visibility: "private" | "public";
}

/**
 * What an install updates from: `mac` a Developer ID signed app (Squirrel.Mac), `appimage` the
 * Linux AppImage, which replaces its own file, and `deb` the Linux .deb, which never installs
 * anything itself: it links to the release for apt to install.
 */
export type AppUpdateTarget = "mac" | "appimage" | "deb";

export interface AppUpdateState {
  readonly status: AppUpdateStatus;
  /** Absent in older shells, which only ever had `mac`. */
  readonly target?: AppUpdateTarget;
  /** The available release's GitHub page, for a `deb` install to download from. */
  readonly releaseUrl?: string | null;
  readonly channel: UpdateChannel;
  readonly currentVersion: string;
  /** The newer release found, from `available` on. */
  readonly availableVersion: string | null;
  /** The verified download a restart would install. */
  readonly downloadedVersion: string | null;
  /** The release's plain-text notes, bounded; null when it has none. */
  readonly releaseNotes: string | null;
  /** ISO time the release was published. */
  readonly releaseDate: string | null;
  /** 0 to 100 while downloading. */
  readonly percent: number | null;
  /** Epoch ms the last check finished. */
  readonly checkedAt: number | null;
  /** The running check, or the last one, was asked for by the user rather than the timer. */
  readonly manual: boolean;
  /** Why the last step failed or was refused, in one line. */
  readonly message: string | null;
  readonly errorStep: AppUpdateErrorStep | null;
  readonly notApplied: AppUpdateNotApplied | null;
  /**
   * This installation can replace itself: packaged, in Applications and writable on macOS; an
   * AppImage whose file and folder this user can write on Linux. Always false for a `deb`.
   */
  readonly canInstall: boolean;
}

/**
 * Electron's updater on Developer ID signed macOS installs and the Linux AppImage, and the
 * check-only updater of the Linux .deb. Absent in older shells; `state` resolves null everywhere
 * else: Windows' `gh` updater, and unsigned macOS builds, which have no in-app updater.
 */
export interface DesktopNativeUpdates {
  state(): Promise<AppUpdateState | null>;
  onState(callback: (state: AppUpdateState) => void): () => void;
  /** Checks `channel` now, as the user asked; resolves once the check settled. */
  check(channel: UpdateChannel): Promise<AppUpdateState>;
  /** Downloads and verifies the available update; progress arrives through `onState`. */
  download(): Promise<AppUpdateState>;
  /**
   * Stops Gram for the update `version` (the stop fence) and restarts into it. Resolves with the
   * state: `installing` on the way out, or the refusal's reason with nothing quit.
   */
  install(version: string): Promise<AppUpdateState>;
  /** Clears a shown error or "not applied" notice. */
  dismiss(): Promise<AppUpdateState>;
}

/** A window's socket to the server, as `DesktopBridge.reportConnection` sends it. */
export interface DesktopConnectionReport {
  readonly status: "connecting" | "open" | "reconnecting" | "expired";
  /** Failed attempts since it was last open. */
  readonly attempt?: number | undefined;
}

/** Identity of this running desktop process, independent of release checks. */
export interface AppBuildInfo {
  readonly version: string;
  readonly packaged: boolean;
  /** Captured from a clean checkout at build time. Absent for dirty/unknown source. */
  readonly sourceCommit?: string;
}

/** Native affordances the desktop preload exposes on `window.gram`. Absent in a browser. */
/**
 * "Open at login", as the OS keeps it: macOS's Login Items (`SMAppService`) or the Windows run key.
 * `needsApproval` means macOS registered the app but waits for the user to allow it in System
 * Settings → General → Login Items.
 */
export interface LaunchAtLogin {
  readonly enabled: boolean;
  readonly needsApproval: boolean;
}

/**
 * What the shell saw happen to the newest of Gram's notifications since it started. Electron can't
 * read whether the OS allows them, so this is the only honest status: `sent` (no answer from the OS
 * yet), `shown` (the OS accepted it, though Focus or the alert style can still keep it off screen),
 * `clicked`, or `failed` with the OS's error, which on macOS is what not being allowed looks like.
 */
export interface NotificationStatus {
  readonly supported: boolean;
  readonly last: {
    readonly outcome: "sent" | "shown" | "clicked" | "failed";
    readonly at: number;
    /** Whether it was Settings' test notification. */
    readonly test: boolean;
    readonly error?: string;
  } | null;
}

/** This machine as a personal device of hosted servers, as Settings shows it. */
export interface HostedDeviceView {
  /** Why lending can't be offered on this computer; signing in may still work. */
  readonly unavailable?: "no-keyring" | "no-lock-signal" | "settings-edited";
  readonly servers: ReadonlyArray<{
    readonly origin: string;
    /** The server's own words. */
    readonly name: string;
    readonly signedIn: boolean;
    /**
     * Its sign-in on this computer ended (the server ended it, or none was kept): signed out until
     * the person signs in again, unlike a server not reached yet. Absent from shells older than it.
     */
    readonly ended?: true;
    readonly paused: boolean;
    readonly problem?: string;
    /** It takes threads moved from this computer. Absent from shells older than it. */
    readonly takesThreads?: boolean;
    /** It gives threads that moved there back to this computer. Absent from shells older than it. */
    readonly givesThreads?: boolean;
    /** It runs work sent from this computer. Absent from shells older than it. */
    readonly runsWork?: boolean;
    /** It takes what waits on the person here, for its inbox. Absent from shells older than it. */
    readonly takesAsks?: boolean;
    /**
     * Where the person allowed what waits on them here to go on this server, and from which of
     * this computer's workspaces (Gram's ids, with their names then). Absent: nothing goes.
     */
    readonly asks?: {
      readonly workspaceId: string;
      readonly local: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    };
    /**
     * Whether its workspaces show in the sidebar beside this computer's (Settings → Hosted
     * servers → Show in the sidebar). On unless the person turned it off. Absent from shells
     * older than it, which show none there.
     */
    readonly sidebar?: boolean;
    /**
     * It shows its workspaces in a pane of the main window (`workspace_pane_pages`), so a
     * workspace opens there rather than in a window of its own. Absent from shells older than it.
     */
    readonly panes?: boolean;
    /**
     * Its workspaces' names as last listed, kept while the server can't be listed now (signed
     * out, or not answering), so the sidebar still names them. Absent from shells older than it.
     */
    readonly listed?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly workspaces: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly organisation: string;
      readonly policy: "off" | "read" | "on";
      readonly lending: "off" | "on" | "resume";
      readonly readOnly: boolean;
      readonly folders: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
        readonly path: string;
      }>;
      readonly connected: boolean;
    }>;
  }>;
}

/** What hosted workspaces asked of this computer and how it was answered, newest first. */
export interface HostedDeviceActivity {
  /** A record is kept on this computer: not without a keyring, or while the settings are edited. */
  readonly kept: boolean;
  /** The file is as Gram wrote it. When it isn't, only the lines before the edit are listed. */
  readonly intact: boolean;
  /** The file was found edited when Gram started and was set aside beside the new one. */
  readonly setAside: boolean;
  readonly entries: ReadonlyArray<{
    /** Milliseconds since the epoch, by this computer's clock. */
    readonly time: number;
    readonly origin: string;
    readonly workspace: string;
    /** The server's words. */
    readonly threadTitle: string;
    readonly folder: string;
    readonly kind: "exec" | "read" | "list" | "app";
    readonly what: string;
    readonly answer: "allowed" | "withdrawn" | DeviceRefusalReason;
    /** It was allowed beforehand, for when the person is away. */
    readonly standing?: boolean;
    readonly exitCode?: number;
    readonly signal?: string;
    readonly timedOut?: boolean;
  }>;
  /** Older lines than these are in the file. */
  readonly more: boolean;
}

export type HostedDeviceDone = { readonly ok: true } | { readonly ok: false; readonly why: string };

/**
 * What a hosted server says of a workspace before it is moved there: which of its repositories
 * the server reaches, and the most autonomy the organisation allows where that is less than the
 * workspace has. Asked with the person's sign-in; nothing is sent or changed by asking.
 */
export type HostedMoveCheck =
  | {
      readonly ok: true;
      readonly repositories: ReadonlyArray<{
        /** As the server names it: `owner/name`. */
        readonly name: string;
        readonly reached: boolean;
      }>;
      readonly autonomyCeiling?: "supervised" | "publish" | "full";
    }
  | { readonly ok: false; readonly why: string };

/** Where a move is: workers stopping here, the bundle going up, the server setting it up. */
export interface HostedMoveProgress {
  readonly stage: "stopping" | "sending" | "settingUp";
  /** While sending: how much of the bundle the server has. */
  readonly sentBytes?: number;
  readonly totalBytes?: number;
}

/** How a move ended. `left` is what did not come, in the words the server's orchestrator was told. */
export type HostedMoveDone =
  | {
      readonly ok: true;
      /** Milliseconds since the epoch. */
      readonly movedAt: number;
      /** The workspace's address on the server, for the browser. */
      readonly url?: string;
      readonly left: readonly string[];
    }
  | { readonly ok: false; readonly cancelled?: boolean; readonly why: string };

/** How a thread's move to a server ended: the thread there, or why not, in the server's words. */
export type HostedThreadMoved =
  | {
      readonly ok: true;
      readonly threadId: string;
      /** What the server says to tell the person. */
      readonly notes: readonly string[];
      /** Where to open it there, when the server says. */
      readonly url?: string;
    }
  | {
      readonly ok: false;
      readonly why: string;
      /** No clear answer: the server may have it. Sending it again answers the thread it made. */
      readonly unknown?: true;
    };

/** A thread asked for from a server, to bring back: its bundle, or why not, in the server's words. */
export type HostedThreadFetched =
  | { readonly ok: true; readonly bundle: unknown }
  | { readonly ok: false; readonly why: string };

/**
 * How settling a thread's copy on a server ended. `unknown`: no clear answer, so the copy there
 * may still take work; settling again is safe.
 */
export type HostedThreadSettled =
  | { readonly ok: true }
  | { readonly ok: false; readonly why: string; readonly unknown?: true };

/** Work to run on a server, as a new thread of a workspace there. */
export interface HostedWorkToSend {
  /** `owner/name` or a git URL, the main one first. */
  readonly repositories: readonly string[];
  readonly text: string;
  readonly title?: string;
  readonly branch?: string;
  /** The caller's own id for this send: sent again, it is the same send. */
  readonly clientKey: string;
}

/** How sending work ended. `unknown`: no clear answer; sending again with its key is safe. */
export type HostedWorkSent =
  | { readonly ok: true; readonly threadId: string; readonly branch?: string }
  | { readonly ok: false; readonly why: string; readonly unknown?: true };

/** What a wait on a thread sent from here saw. The server's words. */
export type HostedWorkWaited =
  | {
      readonly ok: true;
      readonly happened: boolean;
      /** The newest message: the next wait starts after it. */
      readonly latest?: string;
      /** Its last reply, when it replied. */
      readonly reply?: string;
      readonly title: string;
      /** `waiting` is waiting on a person there. */
      readonly state: "running" | "waiting" | "done" | "failed" | "stopped";
      readonly working: boolean;
    }
  | { readonly ok: false; readonly why: string };

/** How a message into a thread sent from here ended. */
export type HostedWorkMessaged =
  | { readonly ok: true; readonly queued: boolean; readonly after?: string }
  | { readonly ok: false; readonly why: string; readonly unknown?: true };

/** The corner of the companion window that stays put while it changes size. */
export type CompanionCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

/**
 * What a key pressed outside Gram asks of the companion: `summon` opens its chat focused, or puts
 * it back; `talk-start` and `talk-stop` are a push-to-talk key's press and release; `talk` is one
 * press that starts listening, or sends what was heard.
 */
export type CompanionCommand = "summon" | "talk" | "talk-start" | "talk-stop";

export const COMPANION_COMMANDS: readonly CompanionCommand[] = [
  "summon",
  "talk",
  "talk-start",
  "talk-stop",
];

export const isCompanionCommand = (value: unknown): value is CompanionCommand =>
  typeof value === "string" && (COMPANION_COMMANDS as readonly string[]).includes(value);

/** The companion's keys that answer from any app, as Electron accelerators; absent means none. */
export interface CompanionGlobalKeys {
  readonly summon?: string | undefined;
  readonly talk?: string | undefined;
}

/**
 * What the app's windows and the companion's own keep of the companion's setup, by storage key.
 * The companion window keeps its storage apart from the app's (its own session, or its own process
 * on Linux), so the shell carries each change across.
 */
export const COMPANION_SETUP_KEYS = ["gram.companion", "gram.companion-skins"] as const;
export type CompanionSetupKey = (typeof COMPANION_SETUP_KEYS)[number];

/** One kept piece of the companion's setup: the stored text under its key. */
export interface CompanionSetupEntry {
  readonly key: CompanionSetupKey;
  readonly value: string;
}

/**
 * How the shell took `setGlobalKeys`: `unsupported` where the desktop gives apps no global keys
 * (Wayland), so the person binds `gram --companion=<command>` in their compositor instead.
 */
export type CompanionGlobalKeysResult =
  | { readonly kind: "unsupported" }
  | { readonly kind: "registered"; readonly failed: readonly (keyof CompanionGlobalKeys)[] };

/**
 * The companion as a window of its own beside the app's: a small frameless, transparent window over
 * the desktop holding the companion's icon and its dropdown. The app's windows stay as they are.
 */
/** A workspace the companion can talk to, as its tray menu lists it. */
export interface CompanionWorkspace {
  readonly id: string;
  readonly name: string;
}

/** `CompanionWorkspaces.current` when the companion follows every workspace's orchestrator. */
export const COMPANION_ALL_WORKSPACES = "*";

/** The widest the companion's window grows, in the page's CSS pixels; the page lays out within it. */
export const COMPANION_MAX_WIDTH = 1040;

/** The tallest the companion's window grows, in the page's CSS pixels. */
export const COMPANION_MAX_HEIGHT = 800;

/**
 * The workspaces the companion can talk to, and the one it talks to now:
 * `COMPANION_ALL_WORKSPACES` when it follows them all.
 */
export interface CompanionWorkspaces {
  readonly workspaces: readonly CompanionWorkspace[];
  readonly current: string | undefined;
  /**
   * The connected sources the companion can focus on instead, listed under the workspaces; a
   * focus's id is a choice like a workspace's, and `current` when it is the one turned to.
   */
  readonly focuses?: readonly CompanionWorkspace[];
  /**
   * The companions hosted servers keep for the person, each named with its workspace and server and
   * listed first; one's id is a choice like a workspace's.
   */
  readonly hosted?: readonly CompanionWorkspace[];
}

/**
 * One "look at this" picture, or why there is none: no window to look at, one on the person's hidden
 * list, one not on screen, no permission to capture the screen, no way to on this desktop, looks
 * turned off, no press or Enter from the person just before, a card the shell still asks for, a
 * window other than the one they were shown, or the capture failed.
 */
export type CompanionLook =
  | {
      readonly ok: true;
      readonly png: Uint8Array;
      readonly app: string;
      readonly title?: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "none"
        | "hidden"
        | "offscreen"
        | "permission"
        | "unsupported"
        | "off"
        | "unasked"
        | "ask"
        | "changed"
        | "failed";
    };

/** The person's awareness settings as the companion page tells the shell, which holds them. */
export interface CompanionAwareness {
  readonly ambient: boolean;
  readonly look: CompanionLookMode;
  readonly hidden: readonly string[];
}

/** What the desktop around the companion window is doing, as its shell sees it. */
export interface CompanionSurroundings {
  /** The focused window is fullscreen. */
  readonly fullscreen: boolean;
  /** The screen is being shared or recorded. */
  readonly sharing: boolean;
  /** The classes of the windows on a visible workspace, lower-cased, to find a meeting app. */
  readonly classes: readonly string[];
  /** When the person went idle (epoch ms); absent while they are at the computer. */
  readonly idleSince?: number;
  /**
   * Whether the shell can see the desktop's fullscreen window, screen shares and open apps at all
   * (under Hyprland); `false` where it can't, so those three always read calm and nothing claims
   * to notice them. A share already going before Gram started is seen from the monitors' `RECORD`
   * mark (Hyprland 0.57+); older Hyprland tells shares only as they start and stop.
   */
  readonly watched?: boolean;
}

/** @deprecated Only older shells report pointer proximity. */
export interface CompanionPointer {
  /** Within reach of the icon, or over it. */
  readonly near: boolean;
  /** It has rested on the icon long enough to mean it. */
  readonly rested: boolean;
}

/** A do-not-disturb choice from the tray. */
export type CompanionDndChoice = "30m" | "1h" | "morning" | "off-until-turned-off" | "end";

/** The companion's quiet as the tray shows it. */
export interface CompanionQuiet {
  /** Do not disturb runs until this time (epoch ms), until turned off, or is off. */
  readonly dnd: number | "off" | undefined;
  /** Urgent items waiting for the quiet to end. */
  readonly waiting: number;
}

export interface DesktopCompanion {
  /** This window is the companion window. */
  readonly isWindow: boolean;
  /** Shows the companion window, or brings it forward. */
  open(): Promise<void>;
  /** Closes the companion window; the app's windows stay as they are. */
  close(): Promise<void>;
  /**
   * From the companion window: brings the app's window forward, opening `threadId` there when
   * given. The companion stays open. Absent from shells that predate it.
   */
  showApp?(threadId?: string): Promise<void>;
  /** In the app's windows: the companion asked to open `threadId`. */
  onOpenThread?(callback: (threadId: string) => void): () => void;
  /**
   * Sizes the companion window to its content, keeping `corner` where it is on screen. `room` is
   * how much further the window should reach from that corner while a surface is dragged to a
   * size: it gets as much of it as its display has left, and the corner never moves for it.
   */
  fit(size: {
    readonly width: number;
    readonly height: number;
    readonly corner: CompanionCorner;
    readonly room?: { readonly width: number; readonly height: number };
  }): void;
  /** Moves the companion window by a drag's step, kept on the display it is on. */
  moveBy(delta: { readonly dx: number; readonly dy: number }): Promise<void>;
  /**
   * The corner of its display the companion window sits nearest, where its icon goes, so what
   * opens beside it grows toward the middle of the screen.
   */
  placement(): Promise<CompanionCorner>;
  /**
   * The companion window follows the pointer until `dragEnd`, moved by the shell from where the
   * pointer is. The grip is in CSS pixels from the resting square at `corner`, independent
   * of any hint or panel. Without a corner it is relative to the whole window.
   */
  dragStart?(grip: {
    readonly x: number;
    readonly y: number;
    readonly corner?: CompanionCorner;
  }): void;
  /** Renews a drag while its initiating pointer still has capture, even during a pause. */
  dragHeld?(): void;
  /** Cancellation keeps the last move, without following a pointer that lost capture. */
  dragEnd?(cancelled?: boolean): void;
  /** Called in the app's windows when the companion window closed, by `close` or otherwise. */
  onClosed(callback: () => void): () => void;
  /**
   * From the companion window: the workspaces it can talk to and the current one, for the tray's
   * Workspace menu. Absent from shells that predate it.
   */
  setWorkspaces?(list: CompanionWorkspaces): void;
  /** In the companion window: the person picked `workspaceId` in the tray's Workspace menu. */
  onPickWorkspace?(callback: (workspaceId: string) => void): () => void;
  /**
   * From the companion window: the person's awareness settings, which the shell holds and applies
   * to `focused` and `look`. Until they arrive both answer nothing.
   */
  setAwareness?(settings: CompanionAwareness): void;
  /**
   * From the companion window, as the person sends a message: the app they were last in other
   * than the companion and on screen, and its title unless the hidden list names it. Read then,
   * never watched. Nothing when ambient context is off, unless `forLook` asks for the label a look
   * card names. Absent where the shell can't tell.
   */
  focused?(request?: { readonly forLook?: boolean }): Promise<ScreenContext | undefined>;
  /**
   * From the companion window, right after the person pressed or hit Enter there: one picture of
   * the window they were last in, never with the companion or another window in it. `trigger` is
   * what asked: the Look button or card (`control`) or a message sent with Enter (`message`); the
   * shell refuses unless the person's latest press was that. `expect` is the label they were
   * shown, refused when the window changed. `unasked` says no card was shown because the look mode
   * is Allow: the shell refuses it (`ask`) unless the mode it holds, after its own dialog, is Allow
   * too. Kept nowhere by the shell.
   */
  look?(request: {
    readonly trigger: "control" | "message";
    readonly expect?: string;
    readonly unasked?: true;
  }): Promise<CompanionLook>;
  /**
   * In the companion window: what the desktop around it is doing, first as it is now (once the
   * shell has looked), then each change, also after the page reloads. Absent from older shells.
   */
  onSurroundings?(callback: (surroundings: CompanionSurroundings) => void): () => void;
  /** @deprecated Only older shells offer this subscription. New shells leave it absent. */
  onPointer?(callback: (pointer: CompanionPointer) => void): () => void;
  /** From the companion window: clicks go through it to the window below while `on`. */
  passThrough?(on: boolean): void;
  /** From the companion window: its quiet, for the tray's Do not disturb menu. */
  setQuiet?(quiet: CompanionQuiet): void;
  /** In the companion window: the person picked a do-not-disturb choice in the tray. */
  onDoNotDisturb?(callback: (choice: CompanionDndChoice) => void): () => void;
  /**
   * In the companion window: a summon or push-to-talk key was pressed outside Gram. The window is
   * already shown and focused. A command that arrived before the page listened comes at once.
   */
  onCommand?(callback: (command: CompanionCommand) => void): () => void;
  /**
   * From the companion window: put back after a summon, handing the focus to the window that had
   * it before where the desktop allows.
   */
  dismiss?(): void;
  /**
   * From the companion's window: its keys that answer from any app, held while it is open.
   * Replaces the keys set before; empty keys release them.
   */
  setGlobalKeys?(keys: CompanionGlobalKeys): Promise<CompanionGlobalKeysResult>;
  /** Hands a change to the companion's setup to its other windows. */
  shareSetup?(entry: CompanionSetupEntry): void;
  /** A change to the companion's setup another window made. */
  onSetup?(callback: (entry: CompanionSetupEntry) => void): () => void;
  /** The latest setup the shell carried this session, for a window that just opened. */
  latestSetup?(): Promise<readonly CompanionSetupEntry[]>;
}

export interface DesktopBridge extends DesktopWindows {
  readonly platform: "darwin" | "win32" | "linux" | (string & {});
  /** Absolute filesystem path of a dropped/selected `File`. */
  getPathForFile(file: File): string;
  /**
   * Subscribes to menu commands; returns the unsubscribe function. `newWindow` is handled by the
   * shell and not delivered.
   */
  onMenu(callback: (action: DesktopMenuAction) => void): () => void;
  /** The "needs you" count: the dock badge on macOS, a taskbar overlay + flash on Windows. 0 clears. */
  setBadge(count: number): void;
  /** Shows a native notification. The renderer decides when (e.g. only while unfocused). */
  notify(notification: DesktopNotification): void;
  /**
   * Tells the shell how this window's socket to the server stands, as the reconnect banner shows
   * it, so its log can tell a hung window from a lost server. Absent in shells older than it.
   */
  reportConnection?(connection: DesktopConnectionReport): void;
  /** Subscribes to notification clicks; the shell focuses the window first. */
  onNotificationClick(callback: (threadId: string | null) => void): () => void;
  /**
   * Subscribes to what the user does with a notification that has an `id`: an action button, or a
   * click (`"open"`, after the shell focuses the window). Absent in shells older than it.
   */
  onNotificationAction?(callback: (action: DesktopNotificationAction) => void): () => void;
  /** Takes back the notification with `id`, from the screen and Notification Center. */
  withdrawNotification?(id: string): void;
  /** Syncs the native window background, title-bar overlay and appearance with the active palette. */
  setTitleBarTheme(theme: TitleBarTheme): void;
  /** Glass look: macOS vibrancy / Windows Mica, skipped while the OS asks for reduced transparency. */
  setVibrancy(enabled: boolean): void;
  /**
   * The Dock or taskbar icon (`APP_ICONS`), which the shell remembers and applies at launch. Absent
   * in shells older than it.
   */
  appIcon?: {
    get(): Promise<AppIconId>;
    set(icon: AppIconId): Promise<void>;
  };
  /** Gives the menu the user's keybindings, so its accelerators match the renderer's shortcuts. */
  setMenuShortcuts?(shortcuts: MenuShortcuts): void;
  /**
   * Zooms this window one step, or back to actual size: the same zoom as View → Zoom In / Out, for
   * a key press the menu's accelerator didn't catch (see `window-zoom-keys.ts`).
   */
  zoom?(step: WindowZoomStep): void;
  /**
   * This window's zoom factor, 1 at actual size. Zoom scales CSS pixels but not macOS's window
   * buttons, so the room kept for them divides by it. Absent in shells older than it.
   */
  zoomFactor?(): number;
  /**
   * Whether this window is full screen, where macOS hides its window buttons. Absent in shells
   * older than it.
   */
  readonly fullScreen?: {
    get(): Promise<boolean>;
    /** Subscribes to this window entering and leaving full screen; returns the unsubscribe. */
    onChange(callback: (fullScreen: boolean) => void): () => void;
  };
  /**
   * Whether the person is at the machine, as the operating system tells it: `false` while it sleeps,
   * its screen is locked, its session is switched away or it has had no input for minutes; `null`
   * where it can't say. Windows count someone as present only while this isn't `false`. Absent in
   * shells older than it.
   */
  readonly systemPresence?: {
    get(): Promise<boolean | null>;
    /** Subscribes to changes; returns the unsubscribe. */
    onChange(callback: (present: boolean | null) => void): () => void;
  };
  /**
   * Opens an http(s) URL in the default browser. The shell asks first, in a native dialog, unless
   * the link is https to a host in `trustedLinks`; resolves false when nothing opened.
   */
  openExternal(url: string): Promise<boolean>;
  /**
   * Opens `http://localhost:<port>` without asking. The page picks only the port, never a host,
   * path or query, so there is nothing in it for an injected link to carry.
   */
  openLocalPort?(port: number): Promise<boolean>;
  /**
   * The hosts whose links open without asking. Only the shell's own link dialog adds one, so the
   * renderer can read and shrink the list but never grow it. Present when the shell asks about
   * links itself, so the page shouldn't ask as well.
   */
  readonly trustedLinks?: {
    list(): Promise<readonly string[]>;
    remove(host: string): Promise<void>;
    onChange(callback: (hosts: readonly string[]) => void): () => void;
  };
  /**
   * This machine as a personal device of hosted servers, while the hosted features are on:
   * `state` is null while there is none. The page can read it, sign in, sign out and stop
   * lending; lending, resuming, lifting a pause and starting afresh only open a decision the
   * shell draws and the person answers there, so the page can never choose them itself.
   */
  readonly hostedDevice?: {
    state(): Promise<HostedDeviceView | null>;
    signIn(server: string): Promise<HostedDeviceDone>;
    /** Not ok when the server didn't confirm it ended this sign-in there; signed out here all the same. */
    signOut(origin: string): Promise<HostedDeviceDone | void>;
    refresh(origin: string): Promise<HostedDeviceDone>;
    lend(origin: string, workspace: string): Promise<HostedDeviceDone>;
    resume(origin: string, workspace: string): Promise<HostedDeviceDone>;
    stop(origin: string, workspace: string): Promise<void>;
    liftPause(origin: string): Promise<HostedDeviceDone>;
    /**
     * Asks the person, in a dialog the shell draws, to let `origin`'s `workspace` take what waits
     * on them in the local workspaces `local`: each item's kind and a screened title, nothing
     * else. Nothing is sent before they say yes. Absent from shells older than it.
     */
    allowAsks?(
      origin: string,
      workspace: string,
      local: ReadonlyArray<{ readonly id: string; readonly name: string }>,
    ): Promise<HostedDeviceDone>;
    /** Stops sending what waits on the person to `origin`, at once. */
    stopAsks?(origin: string): Promise<void>;
    startAfresh(): Promise<HostedDeviceDone>;
    /** The local record, read again on each call. */
    activity(): Promise<HostedDeviceActivity | null>;
    /**
     * Moving a workspace of this machine to a server signed in to, where the shell can: `check`
     * asks the server what it would take, `start` stops the workspace's workers, sends its bundle
     * and answers once the server has set it up, and `cancel` stops a move under way. Nothing here
     * is deleted by a move, and nothing changes here until the server has it all.
     */
    readonly move?: {
      check(origin: string, workspace: string, workspaceId: string): Promise<HostedMoveCheck>;
      start(origin: string, workspace: string, workspaceId: string): Promise<HostedMoveDone>;
      cancel(): Promise<void>;
      onProgress(callback: (progress: HostedMoveProgress) => void): () => void;
    };
    /**
     * Sends a thread this computer exported (`POST /threads/export`) to a workspace of a server
     * signed in to, with the person's sign-in. Nothing changes here: the caller settles the copy
     * here (`POST /threads/settle`) once this answers. Absent from shells older than it.
     */
    moveThread?(origin: string, workspace: string, bundle: unknown): Promise<HostedThreadMoved>;
    /**
     * Asks a server signed in to for a thread of a workspace there, as a bundle to bring back.
     * Nothing changes there but the ref its edits are kept on: the caller imports it here
     * (`POST /threads/import`), then settles the copy there (`settleThread`).
     */
    fetchThread?(origin: string, workspace: string, threadId: string): Promise<HostedThreadFetched>;
    /** The thread is here now: its copy on the server becomes read-only, saying it came here. */
    settleThread?(
      origin: string,
      workspace: string,
      threadId: string,
      exportedAt: number,
    ): Promise<HostedThreadSettled>;
    /**
     * Work sent from this computer to run on a server signed in to, as a thread of a workspace
     * there, under its rules: `send` starts it, `wait` follows it (at most 20 seconds a call),
     * `message` answers it and `stop` stops its turn. Only threads sent from here, as the server
     * checks. Absent from shells older than it.
     */
    readonly work?: {
      send(origin: string, workspace: string, work: HostedWorkToSend): Promise<HostedWorkSent>;
      wait(
        origin: string,
        workspace: string,
        threadId: string,
        wait: {
          readonly after?: string;
          readonly until?: "reply" | "idle" | "waiting" | "message";
          readonly timeoutSeconds?: number;
        },
      ): Promise<HostedWorkWaited>;
      message(
        origin: string,
        workspace: string,
        threadId: string,
        message: {
          readonly text: string;
          readonly mode?: "queue" | "steer" | "interrupt";
          readonly clientKey: string;
        },
      ): Promise<HostedWorkMessaged>;
      stop(origin: string, workspace: string, threadId: string): Promise<HostedDeviceDone>;
    };
    /**
     * Opens the server's own site for a workspace there in a window of its own, signed in to
     * there as in any browser. A message the person sends from it may carry a turn grant this
     * machine signs (`HostedSiteBridge`). Absent from shells older than it.
     */
    openSite?(origin: string, workspace: string): Promise<HostedDeviceDone>;
    /**
     * Shows the server's own site for a workspace in a pane of this window, over `bounds` (this
     * page's CSS pixels): the site window's partition, preload and rules, drawn by main over the
     * page, which never sees what it shows. Called again as the box moves; the first call after
     * the person's own click or Enter signs it in as the window is. Not ok where the server names
     * no pane page (`panes`). Absent from shells older than it.
     */
    showPane?(
      origin: string,
      workspace: string,
      bounds: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      },
    ): Promise<HostedDeviceDone>;
    /** Hides this window's pane, kept for a return: another page, or an overlay over it. */
    hidePane?(): Promise<void>;
    /**
     * Shows a server's workspaces in the sidebar, or stops showing them, and keeps the choice.
     * Absent from shells older than it.
     */
    showInSidebar?(origin: string, shown: boolean): Promise<void>;
    onChange(callback: () => void): () => void;
  };
  /**
   * "Agent may browse": the public hosts agents may open and read in the Preview pane without a
   * card, apart from `trustedLinks`, since trusting a link to open isn't trusting an agent on the
   * site. Only an approval card's "Always for this host" adds one, so the renderer can read and
   * shrink the list but never grow it. Absent from shells that predate it.
   */
  readonly agentBrowse?: {
    list(): Promise<readonly string[]>;
    remove(host: string): Promise<void>;
    onChange(callback: (hosts: readonly string[]) => void): () => void;
  };
  /** Writes plain text to the system clipboard. */
  copyText(text: string): Promise<void>;
  /** Shows an absolute path selected in Finder / Explorer; resolves false when it doesn't exist. */
  showItemInFolder?(path: string): Promise<boolean>;
  /** The font families installed on this computer, sorted; empty when they can't be listed. */
  listFonts?(): Promise<readonly string[]>;
  /** Opens macOS Privacy & Security → Files & Folders; resolves false elsewhere or on failure. */
  openPrivacySettings?(): Promise<boolean>;
  /**
   * Opens the third-party notices that ship with the app in the system's text viewer; resolves
   * false when the file is missing or won't open. Absent in shells older than it.
   */
  openAcknowledgements?(): Promise<boolean>;
  /** The system folder dialog; the chosen folder, or `undefined` when cancelled. */
  chooseFolder?(options?: { readonly defaultPath?: string }): Promise<string | undefined>;
  /** The app bundle (the `.app` on macOS, else the executable), for diagnostic details. */
  appBundlePath?(): Promise<string>;
  /** Older shells do not supply build provenance. This never reads runtime Git state. */
  appBuildInfo?(): Promise<AppBuildInfo>;
  /**
   * "Keep running in the tray": whether closing the last window leaves the app running in the
   * system tray rather than quitting. Kept by the shell, off unless turned on. On macOS, whose Dock
   * keeps a windowless app anyway, it only shows the menu bar item. Absent in shells older than it.
   */
  readonly keepInTray?: {
    get(): Promise<boolean>;
    set(enabled: boolean): Promise<void>;
    /** Subscribes to changes from any window; returns the unsubscribe function. */
    onChange(callback: (enabled: boolean) => void): () => void;
  };
  /**
   * "Open at login". `get` resolves null where the shell can't offer it (Linux, a development or
   * smoke run). A login launch starts with its windows hidden. Absent in shells older than it.
   */
  readonly launchAtLogin?: {
    get(): Promise<LaunchAtLogin | null>;
    set(enabled: boolean): Promise<LaunchAtLogin | null>;
    /** Opens System Settings → General → Login Items; resolves false elsewhere or on failure. */
    openSettings(): Promise<boolean>;
  };
  /**
   * Settings' notification row: the newest notification's outcome, a test notification, and the
   * system's notification settings. Absent in shells older than it.
   */
  readonly notificationStatus?: {
    get(): Promise<NotificationStatus>;
    /** Subscribes to changes; returns the unsubscribe function. */
    onChange(callback: (status: NotificationStatus) => void): () => void;
    sendTest(): Promise<void>;
    /** Opens the system's notification settings for Gram; resolves false where it can't. */
    openSettings(): Promise<boolean>;
  };
  /**
   * The menu bar's (tray's) asks and workspace status, shown while "Keep running in the tray" (on
   * macOS, "Show in menu bar") is on. `show` replaces what this window last sent; the shell offers
   * an answer only under lines it shows whole (`trayLinesWhole`). What the user picks comes back
   * through `onAction`, to the window that sent the menu. Absent in shells older than it.
   */
  readonly tray?: {
    show(menu: TrayMenu): void;
    onAction(callback: (action: TrayAction) => void): () => void;
  };
  /** Companion mode in its own window; absent from shells that predate it. */
  readonly companion?: DesktopCompanion;
  /** Local dictation, behind the voice input setting; absent from shells that predate it. */
  readonly speech?: DesktopSpeech;
  /** The Preview tab's page, loopback only; absent from shells that predate it. */
  readonly preview?: DesktopPreview;
  /** Pinned pages, in the `gram-pages` session; absent from shells that predate them. */
  readonly pages?: DesktopPages;
  readonly updates: {
    check(channel: UpdateChannel): Promise<UpdateCheck>;
    /** Installs what `intent` names. Windows only; elsewhere resolves with an error. */
    install(intent: UpdateInstallIntent): Promise<UpdateInstallResult>;
    onProgress(callback: (progress: UpdateProgress) => void): () => void;
    /** Whether windows should check on their own at launch and while running (not in smoke or CI). */
    autoCheck(): Promise<boolean>;
    /** Where this install's updater reads releases, for Settings' copy. Absent in older shells. */
    source?(): Promise<UpdateSource>;
    readonly native?: DesktopNativeUpdates;
  };
}

/**
 * What a hosted server's own site gets as `window.gramHostedSite` in the window `openSite` opens:
 * one call. `turnGrant` answers a grant for the message the person is sending to `threadId` now,
 * signed by this machine's device key for that server and workspace, or null: when this machine
 * isn't lending to that workspace, the call didn't come from the server's own page, or no key
 * was pressed or button clicked in the window just before. One gesture gives one grant.
 *
 * `turnNote` is asked in its place where it is there, and says why there is no grant. When its
 * answer has `later` and the message's turn then asks for this machine, the page calls
 * `turnGrantLater`, once: the app may offer the person to lend a folder, in a surface of its own,
 * and answers a grant for that same message when they do. Absent from shells older than them.
 *
 * `sendAgentLogin` sends a named agent's login on this computer to the server, after the person
 * confirms it in a dialog the app draws itself, and answers only how that ended, never the login.
 * Absent from shells older than it.
 *
 * `speech` is local dictation for the page, with the same calls as the app's own page has. The app
 * decides what each needs: opening a session may be refused without a key or button the person just
 * pressed, and fetching or deleting a model may be asked about by the app itself. Absent where the app has no dictation for it.
 *
 * `window` is there when the page draws up to the window's top edge, under macOS's window buttons,
 * and has to keep room for them. Absent where the window has a title bar of its own.
 */
export interface HostedSiteBridge {
  turnGrant(threadId: string): Promise<SignedTurnGrant | null>;
  turnNote?(threadId: string): Promise<HostedSiteTurnNote | null>;
  turnGrantLater?(threadId: string): Promise<HostedSiteTurnNote | null>;
  sendAgentLogin?(request: { readonly agent: HostedSiteAgent }): Promise<HostedSiteAgentLogin>;
  readonly speech?: DesktopSpeech;
  readonly window?: Pick<DesktopBridge, "platform" | "zoomFactor" | "fullScreen">;
  readonly asks?: HostedSiteAsks;
}

/**
 * Where a thread's page keeps the place of something this computer asks its person
 * (`ApprovalRequest.onDevice`). The app draws the ask there itself, over the page, which can't read,
 * cover or answer it. The page says where the place is and hears how tall to make it, no more.
 */
export interface HostedSiteAsks {
  /** The keys that move the focus into the ask, which only the app does ("mod+shift+j"). */
  readonly keys: string;
  /** Said once, as the page loads: without it the app draws its asks where it did before. */
  keepsPlaces(): void;
  /**
   * The place's box in the page's pixels, while it is whole in sight and still, said again at least
   * once a second; `null` while it isn't. Answers how tall the ask wants to be, 0 before it is known,
   * and `null` where this computer isn't asking that.
   */
  place(
    requestId: string,
    box: { x: number; y: number; width: number; height: number } | null,
  ): Promise<number | null>;
  onTall(told: (ask: { readonly requestId: string; readonly height: number }) => void): () => void;
}

/** What `turnNote` and `turnGrantLater` answer: a grant, or why there is none. */
export type HostedSiteTurnNote =
  | { readonly grant: SignedTurnGrant }
  | {
      readonly why: "not-lent" | "not-connected" | "paused" | "declined";
      /** Where in the app the person changes that, in the app's own words. */
      readonly how?: string;
      /** `turnGrantLater` may still give one for this message. */
      readonly later?: boolean;
    };

/** The agents whose local login a hosted site may ask for. */
export type HostedSiteAgent = "antigravity";

/**
 * How one `sendAgentLogin` ended, as the page is told it: never the login.
 *
 * - `connected`: the server took it; `email` is the account the login is for, as the agent's own
 *   store names it on this computer and the person confirmed it in the dialog. Always present: a
 *   login whose store names no address is never sent (`unreadable`).
 * - `workspace`: the account's plan isn't a personal one the server takes.
 * - `didnt-work`: the server checked the login and the agent didn't accept it.
 * - `other-account`: the same login is connected to another account there.
 * - `not-allowed`: the server or the organisation doesn't allow it.
 * - `declined`: the person chose Cancel, or the OS didn't let the app read the login.
 * - `not-found`: no login on this computer.
 * - `unreadable`: a login is there but the app couldn't read it.
 * - `unavailable`: the server didn't answer, or not in time.
 * - `refused`: the app didn't take the call (not the server's own page, no click or Enter just
 *   before, too soon after the last, or the server names no such agent), and nothing was read; or
 *   it dropped a call it took, because the page or the sign-in changed before the dialog or before
 *   sending. Nothing was sent.
 */
export type HostedSiteAgentLogin =
  | { readonly outcome: "connected"; readonly email: string }
  | {
      readonly outcome:
        | "workspace"
        | "didnt-work"
        | "other-account"
        | "not-allowed"
        | "declined"
        | "not-found"
        | "unreadable"
        | "unavailable"
        | "refused";
    };
