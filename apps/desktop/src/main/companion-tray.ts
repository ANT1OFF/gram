import { COMPANION_ALL_WORKSPACES, type CompanionWorkspaces } from "@gram/contracts/desktop-bridge";
import { Menu, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";

interface TrayActions {
  readonly toggleShown: () => void;
  readonly showApp: () => void;
  readonly close: () => void;
  readonly quit: () => void;
  readonly pickWorkspace?: (workspaceId: string) => void;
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

/**
 * The tray menu: show or hide, the workspace whose orchestrator the companion talks to (marked,
 * once the page has listed them), Open Gram, close and quit.
 */
export function trayMenu(
  actions: TrayActions,
  list: CompanionWorkspaces | undefined,
): MenuItemConstructorOptions[] {
  const pick = actions.pickWorkspace;
  const workspaces: MenuItemConstructorOptions[] =
    pick === undefined || list === undefined || list.workspaces.length === 0
      ? []
      : [
          {
            label: "Workspace",
            submenu: [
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
  const build = () => tray?.setContextMenu(Menu.buildFromTemplate(trayMenu(options, list)));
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
  };
}
