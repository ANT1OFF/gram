import { Menu, Tray, type NativeImage } from "electron";

/**
 * The companion's own tray icon, beside the app's: it is there while the companion window is, so
 * the companion shows as an app of its own in the system tray. A click shows or hides the window.
 */
export function createCompanionTray(options: {
  readonly icon: () => NativeImage;
  readonly toggleShown: () => void;
  readonly showApp: () => void;
  readonly close: () => void;
  readonly quit: () => void;
}) {
  let tray: Tray | undefined;
  return {
    show(): void {
      if (tray !== undefined) return;
      tray = new Tray(options.icon());
      tray.setToolTip("Gram companion");
      tray.on("click", options.toggleShown);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: "Show or hide companion", click: options.toggleShown },
          { label: "Open Gram", click: options.showApp },
          { type: "separator" },
          { label: "Close companion", click: options.close },
          { label: "Quit Gram", click: options.quit },
        ]),
      );
    },
    hide(): void {
      tray?.destroy();
      tray = undefined;
    },
  };
}
