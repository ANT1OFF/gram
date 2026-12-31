import { ThreadId } from "@gram/contracts";

import { focusLost } from "@/lib/use-return-focus";
import { TerminalPanel } from "@/panels/terminal/terminal-panel";
import { useTerminalsStore } from "@/panels/terminal/terminals-store";

import type { ThreadTerminalProps } from "./contract";
import { ThreadConnection } from "./thread-connection";

const forgetTabsButLeaveShellsRunning = (threadId: string) =>
  useTerminalsStore.setState((s) => {
    const { [threadId]: _closed, ...byThread } = s.byThread;
    return { byThread };
  });

const isOpenPanesButton = (element: Element | null) =>
  element?.matches('button[aria-expanded="true"]:not([aria-haspopup])') === true;

const nobodyTypesElsewhere = (panel: HTMLElement): boolean =>
  focusLost() ||
  panel.closest("section")?.contains(document.activeElement) === true ||
  isOpenPanesButton(document.activeElement);

/**
 * A thread's terminals on a page that hasn't mounted the app, on a connection of their own that
 * closes with them. The server decides who may open one, as it does for the app's. As one opens it
 * takes the keys only from the page itself, from the `<section>` around it, or from the button that
 * opened it, which says so with `aria-expanded`.
 */
export function ThreadTerminal({ threadId, server }: ThreadTerminalProps) {
  const forget = () => forgetTabsButLeaveShellsRunning(threadId);
  return (
    <ThreadConnection
      threadId={threadId}
      server={server}
      opening="Starting a terminal…"
      onOpen={forget}
      onClose={forget}
    >
      <TerminalPanel threadId={ThreadId.make(threadId)} focusOnOpen={nobodyTypesElsewhere} />
    </ThreadConnection>
  );
}
