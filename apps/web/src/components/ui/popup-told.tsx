import { useRef } from "react";

import { useTellPopup } from "@/lib/overlay-opened";

/** Inside a menu's or a picker's popup: tells the app around it that it is open. */
export function PopupTold() {
  const inside = useRef<HTMLSpanElement>(null);
  useTellPopup(inside);
  return <span ref={inside} hidden />;
}
