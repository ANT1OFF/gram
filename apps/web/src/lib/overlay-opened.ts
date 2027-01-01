import { createContext, useContext, type RefObject } from "react";

import { useLatest, useSubscription } from "./effects";

/**
 * What the app around these is told when a dialog, a sheet, a menu or a picker opens: how to close
 * it. It answers with what to call once it has closed. An app that keeps a history of its own lets
 * Back close it.
 */
export const OverlayOpened = createContext<((close: () => void) => () => void) | undefined>(
  undefined,
);

export function useTellOpened(open: boolean, onClose: () => void) {
  const opened = useContext(OverlayOpened);
  const latest = useLatest(onClose);
  useSubscription(
    () => (open ? opened?.(() => latest.current()) : undefined),
    [open, opened, latest],
  );
}

/**
 * The same for a popup that is there while it is open and while it fades out. It counts as closed
 * from when it starts to fade. It closes as Escape closes it.
 */
export function useTellPopup(inside: RefObject<HTMLElement | null>) {
  const opened = useContext(OverlayOpened);
  useSubscription(() => {
    const popup = inside.current?.parentElement;
    if (!opened || !popup) return undefined;
    const escape = () =>
      void inside.current?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    let closed: (() => void) | undefined;
    const follow = () => {
      if (!popup.hasAttribute("data-closed")) return void (closed ??= opened(escape));
      closed?.();
      closed = undefined;
    };
    follow();
    const changed = new MutationObserver(follow);
    changed.observe(popup, { attributes: true, attributeFilter: ["data-closed"] });
    return () => {
      changed.disconnect();
      closed?.();
    };
  }, [opened, inside]);
}
