import {
  COMPANION_ALL_WORKSPACES,
  type CompanionDndChoice,
  type CompanionQuiet,
  type CompanionWorkspaces,
} from "@gram/contracts/desktop-bridge";
import { Menu, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";

interface TrayActions {
  readonly toggleShown: () => void;
  readonly showApp: () => void;
  readonly close: () => void;
  readonly quit: () => void;
  readonly pickWorkspace?: (workspaceId: string) => void;
  readonly doNotDisturb?: (choice: CompanionDndChoice) => void;
}

const clock = (at: Date): string =>
  `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;

/** How long do not disturb runs, in the menu's words: "until 15:32", "until tomorrow 08:00". */
export function dndUntilLabel(until: number | "off", now: number): string {
  if (until === "off") return "until you turn it off";
  const end = new Date(until);
  const today = new Date(now);
  if (end.toDateString() === today.toDateString()) return `until ${clock(end)}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (end.toDateString() === tomorrow.toDateString()) return `until tomorrow ${clock(end)}`;
  return `until ${end.toLocaleDateString(undefined, { weekday: "short" })} ${clock(end)}`;
}

function dndMenu(
  pick: (choice: CompanionDndChoice) => void,
  quiet: CompanionQuiet | undefined,
  now: number,
): MenuItemConstructorOptions {
  const on =
    quiet?.dnd !== undefined && (quiet.dnd === "off" || quiet.dnd > now) ? quiet.dnd : undefined;
  const waiting = quiet?.waiting ?? 0;
  const state: MenuItemConstructorOptions[] =
    on === undefined
      ? []
      : [
          { label: `On ${dndUntilLabel(on, now)}`, enabled: false },
          ...(waiting > 0 ? [{ label: `${waiting} waiting`, enabled: false }] : []),
          { label: "Turn off", click: () => pick("end") },
          { type: "separator" as const },
        ];
  return {
    label: on === undefined ? "Do not disturb" : "Do not disturb (on)",
    submenu: [
      ...state,
      { label: "For 30 minutes", click: () => pick("30m") },
      { label: "For 1 hour", click: () => pick("1h") },
      { label: "Until 08:00 tomorrow", click: () => pick("morning") },
      { label: "Until I turn it off", click: () => pick("off-until-turned-off") },
    ],
  };
}

const focusItems = (
  list: CompanionWorkspaces,
  pick: (id: string) => void,
): MenuItemConstructorOptions[] =>
  (list.focuses ?? []).length === 0
    ? []
    : [
        { type: "separator" as const },
        { label: "Focus", enabled: false },
        ...(list.focuses ?? []).map((focus) => ({
          label: focus.name,
          type: "radio" as const,
          checked: focus.id === list.current,
          click: () => pick(focus.id),
        })),
      ];

const hostedItems = (
  list: CompanionWorkspaces,
  pick: (id: string) => void,
): MenuItemConstructorOptions[] =>
  (list.hosted ?? []).length === 0
    ? []
    : [
        ...(list.hosted ?? []).map((companion) => ({
          label: companion.name,
          type: "radio" as const,
          checked: companion.id === list.current,
          click: () => pick(companion.id),
        })),
        { type: "separator" as const },
      ];

/**
 * The tray menu: show or hide, the hosted companion or the workspace whose orchestrator it
 * talks to (marked, once the page has listed them), Open Gram, close and quit.
 */
export function trayMenu(
  actions: TrayActions,
  list: CompanionWorkspaces | undefined,
  quiet?: CompanionQuiet,
  now: number = Date.now(),
): MenuItemConstructorOptions[] {
  const pick = actions.pickWorkspace;
  const workspaces: MenuItemConstructorOptions[] =
    pick === undefined ||
    list === undefined ||
    list.workspaces.length + (list.hosted ?? []).length === 0
      ? []
      : [
          {
            label: "Workspace",
            submenu: [
              ...hostedItems(list, pick),
              {
                label: "All workspaces",
                type: "radio" as const,
                checked: list.current === COMPANION_ALL_WORKSPACES,
                click: () => pick(COMPANION_ALL_WORKSPACES),
              },
              { type: "separator" as const },
              ...list.workspaces.map((workspace) => ({
                label: workspace.name,
                type: "radio" as const,
                checked: workspace.id === list.current,
                click: () => pick(workspace.id),
              })),
              ...focusItems(list, pick),
            ],
          },
        ];
  return [
    { label: "Show or hide companion", click: actions.toggleShown },
    ...workspaces,
    ...(actions.doNotDisturb === undefined ? [] : [dndMenu(actions.doNotDisturb, quiet, now)]),
    { label: "Open Gram", click: actions.showApp },
    { type: "separator" },
    { label: "Close companion", click: actions.close },
    { label: "Quit Gram", click: actions.quit },
  ];
}

/**
 * The companion's own tray icon, beside the app's: it is there while the companion window is, so
 * the companion shows as an app of its own in the system tray. A click shows or hides the window.
 */
export function createCompanionTray(options: TrayActions & { readonly icon: () => NativeImage }) {
  let tray: Tray | undefined;
  let list: CompanionWorkspaces | undefined;
  let quiet: CompanionQuiet | undefined;
  let ends: ReturnType<typeof setTimeout> | undefined;
  const build = () => tray?.setContextMenu(Menu.buildFromTemplate(trayMenu(options, list, quiet)));
  return {
    show(): void {
      if (tray !== undefined) return;
      tray = new Tray(options.icon());
      tray.setToolTip("Gram companion");
      tray.on("click", options.toggleShown);
      build();
    },
    hide(): void {
      tray?.destroy();
      tray = undefined;
    },
    /** The workspaces the companion's page listed, for the Workspace menu. */
    setWorkspaces(next: CompanionWorkspaces): void {
      list = next;
      build();
    },
    /** The companion's quiet, for the Do not disturb menu; rebuilt again when it runs out. */
    setQuiet(next: CompanionQuiet): void {
      quiet = next;
      if (ends !== undefined) clearTimeout(ends);
      ends = undefined;
      const left = typeof next.dnd === "number" ? next.dnd - Date.now() : 0;
      if (left > 0 && left < 2 ** 31 - 1) ends = setTimeout(build, left + 50);
      build();
      tray?.setToolTip(
        typeof next.dnd === "number" && left > 0
          ? `Gram companion · do not disturb ${dndUntilLabel(next.dnd, Date.now())}`
          : next.dnd === "off"
            ? "Gram companion · do not disturb"
            : "Gram companion",
      );
    },
  };
}
