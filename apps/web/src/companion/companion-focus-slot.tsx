import { lazy, Suspense } from "react";

import type { FocusThread } from "./companion-focus-thread";

const Panel = lazy(() =>
  import("./companion-focus-panel").then((m) => ({ default: m.FocusPanel })),
);
const Foot = lazy(() => import("./companion-focus-panel").then((m) => ({ default: m.FocusFoot })));

/** The focus's open items above the chat, loaded only once a focus is on. */
export function FocusTop({ focus }: { focus: FocusThread }) {
  return (
    <Suspense>
      <Panel focus={focus} />
    </Suspense>
  );
}

/** The focus's read-only line under the chat. */
export function FocusBottom({ focus }: { focus: FocusThread }) {
  return (
    <Suspense>
      <Foot name={focus.source.name} />
    </Suspense>
  );
}
