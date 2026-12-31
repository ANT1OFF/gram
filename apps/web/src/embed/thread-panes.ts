import { createElement, lazy } from "react";

import type { ThreadDrawingProps, ThreadFilesProps, ThreadSideChatProps } from "./contract";

const Files = lazy(() =>
  import("./thread-files").then((module) => ({ default: module.ThreadFiles })),
);
const SideChat = lazy(() =>
  import("./thread-side-chat").then((module) => ({ default: module.ThreadSideChat })),
);
const Drawing = lazy(() =>
  import("@/thread/widget-card").then((module) => ({ default: module.WidgetCard })),
);

/** Each pane loads its own code as it is first drawn, so a page that shows one never loads the other's. */
export const ThreadFiles = (props: ThreadFilesProps) => createElement(Files, props);
export const ThreadSideChat = (props: ThreadSideChatProps) => createElement(SideChat, props);
export const ThreadDrawing = (props: ThreadDrawingProps) => createElement(Drawing, props);
