import { scriptRunState, type TerminalId, type ThreadId } from "@gram/contracts";
import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { focusLost } from "@/lib/use-return-focus";
import { cn } from "@/lib/utils";
import { Shimmer } from "@/motion";
import { PanelMessage } from "@/panels/panel-message";
import { RunScriptMenu } from "@/scripts/run-script-menu";
import { ScriptRunMark, scriptRunLabel } from "@/scripts/script-run-mark";
import { useThreadProject } from "@/scripts/use-project-scripts";

import { TerminalView } from "./terminal-view";
import {
  closeTerminal,
  ensureTerminals,
  openTerminal,
  restartTerminal,
  terminalProblem,
  useTerminalsStore,
} from "./terminals-store";

/** The thread's terminals: one by default, more via "New terminal", each in its own tab. */
export function TerminalPanel({
  threadId,
  focusOnOpen = true,
}: {
  threadId: ThreadId;
  /**
   * Whether a terminal takes the keys as it opens. Off, one takes them only when they are in the
   * panel already (its + or its tabs), and a click in it gives them to it. A function is asked as
   * each opens, about the panel it is given.
   */
  focusOnOpen?: boolean | ((panel: HTMLElement) => boolean);
}) {
  const api = useApi();
  const entry = useTerminalsStore((s) => s.byThread[threadId]);
  const setActive = useTerminalsStore((s) => s.setActive);
  const setRun = useTerminalsStore((s) => s.setRun);
  const projectId = useThreadProject(threadId);
  const [problem, setProblem] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    ensureTerminals(api, threadId).catch((error: unknown) => {
      if (!cancelled) setProblem(terminalProblem(error));
    });
    return () => {
      cancelled = true;
    };
  }, [api, threadId]);

  const panelRef = useRef<HTMLDivElement>(null);
  const takesKeys = () => {
    const panel = panelRef.current;
    if (panel === null) return false;
    if (panel.contains(document.activeElement)) return true;
    return typeof focusOnOpen === "function" ? focusOnOpen(panel) : focusOnOpen;
  };

  const report = (error: unknown) => setProblem(terminalProblem(error));
  const newTerminal = () => {
    setProblem(undefined);
    openTerminal(api, threadId).catch(report);
  };
  const closeTab = (id: TerminalId) => {
    void closeTerminal(api, threadId, id);
    setTimeout(() => {
      if (!focusLost()) return;
      const panel = panelRef.current;
      (
        panel?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
        panel?.querySelector<HTMLElement>('[aria-label="New terminal"]')
      )?.focus();
    }, 0);
  };

  if (!entry) {
    return problem ? (
      <div className="flex flex-col items-center">
        <PanelMessage>{problem}</PanelMessage>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            setProblem(undefined);
            ensureTerminals(api, threadId).catch(report);
          }}
        >
          Retry
        </Button>
      </div>
    ) : (
      <PanelMessage>
        <Shimmer>Starting a terminal…</Shimmer>
      </PanelMessage>
    );
  }

  return (
    <div ref={panelRef} data-testid="terminal-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 border-b border-border px-1.5 py-1">
        <div
          role="tablist"
          aria-label="Terminals"
          className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto"
        >
          {entry.ids.map((id) => {
            const selected = id === entry.active;
            const script = entry.scripts?.[id];
            const run = entry.runs?.[id];
            const number =
              entry.ids.filter((each) => entry.scripts?.[each] === undefined).indexOf(id) + 1;
            const name = script ?? `Terminal ${number}`;
            return (
              <div
                key={id}
                className={cn(
                  "flex shrink-0 items-center rounded-md text-meta text-muted-foreground",
                  selected && "bg-muted text-foreground",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-script={script}
                  data-run={run}
                  onClick={() => setActive(threadId, id)}
                  className="flex items-center gap-1 rounded-md px-2 py-0.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {run !== undefined && <ScriptRunMark run={run} />}
                  {name}
                  {run !== undefined && <span className="sr-only">, {scriptRunLabel(run)}</span>}
                </button>
                <button
                  type="button"
                  aria-label={script === undefined ? `Close terminal ${number}` : `Close ${script}`}
                  onClick={() => closeTab(id)}
                  className="rounded-sm p-0.5 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <X aria-hidden className="size-icon-chip" />
                </button>
              </div>
            );
          })}
        </div>
        {projectId !== undefined && (
          <RunScriptMenu threadId={threadId} projectId={projectId} size="icon-xs" />
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="New terminal"
          onClick={newTerminal}
        >
          <Plus />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        {entry.ids.length === 0 && <PanelMessage>No terminals. Open one with +.</PanelMessage>}
        {entry.ids.map((id) => (
          <TerminalView
            key={id}
            threadId={threadId}
            terminalId={id}
            shell={entry.shells[id]}
            active={id === entry.active}
            script={entry.scripts?.[id]}
            onExit={(exit) => setRun(threadId, id, scriptRunState(exit))}
            onRestart={() => restartTerminal(api, threadId, id).catch(report)}
            takesKeys={focusOnOpen === true ? undefined : takesKeys}
          />
        ))}
      </div>
      {problem && (
        <p role="alert" className="border-t border-border px-2 py-1.5 text-meta text-danger-text">
          {problem}
        </p>
      )}
    </div>
  );
}
