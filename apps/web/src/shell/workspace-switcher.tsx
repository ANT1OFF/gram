import { useSoloWord } from "@/embed/store";
import type { ThreadId, Workspace, WorkspaceState } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Check, ChevronsUpDown } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";

import { useApi } from "@/api/context";
import { Term } from "@/components/term";
import { Button } from "@/components/ui/button";
import { shortcutHint } from "@/keyboard/bindings";
import { formatKeys, registerShortcut } from "@/keyboard/registry";
import { effectiveKeys, useBindingsStore } from "@/keyboard/bindings-store";
import { withHint } from "@/keyboard/use-shortcut-hint";
import { appPathname } from "@/lib/app-path";
import { EXPLAIN } from "@/lib/explain";
import { seeTerm } from "@/lib/first-use";
import { listIndexForKey } from "@/lib/list-keys";
import { formatRelative } from "@/lib/time";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { useNeedsYouCounts } from "@/orchestration/use-needs-you";
import { useOpenWorkspace } from "@/orchestration/home";
import { useWorkspaces } from "@/orchestration/use-orchestration";
import { useLayoutStore } from "@/stores/layout";
import {
  useThreadLastActivityAt,
  useThreadMetaField,
  useThreadTitle,
} from "@/stores/thread-selectors";
import { useThreadsStore } from "@/stores/threads";
import { threadDisplayTitle } from "@/thread/thread-title";
import { soloThreads } from "@/views/solo-threads";
import { useSettleRule } from "@/views/use-settle-rule";
import { useViewStore } from "@/views/view-store";
import { useViewSolo, useViewWorkspace } from "@/views/view-workspace";

import { TitlebarPopover } from "./titlebar-popover";

const WORKSPACE_KEYS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

const ITEM = "data-switcher-item";

/**
 * Opens `workspace`'s orchestrator, keeping the view: Board shows the next workspace's board. Goes
 * nowhere when the window is there already.
 */
export function useSwitchWorkspace(): (workspace: Workspace) => void {
  const open = useOpenWorkspace();
  return (workspace) => {
    const threadId = workspace.orchestratorThreadId;
    if (threadId !== undefined) {
      const pathname = `/t/${threadId}`;
      if (appPathname() === pathname) return;
      useViewStore.getState().carryView(pathname);
    }
    open(workspace);
  };
}

/**
 * ⌘1–⌘9 switch workspace. Never while typing in a field, so a composer never loses its focus to
 * them.
 */
export function useWorkspaceKeys(): void {
  const workspaces = useWorkspaces();
  const switchTo = useSwitchWorkspace();
  const ref = useRef({ workspaces, switchTo });
  useLayoutEffect(() => {
    ref.current = { workspaces, switchTo };
  });
  useEffect(() => {
    const unregister = WORKSPACE_KEYS.map((n) =>
      registerShortcut({
        id: `workspace.switch${n}`,
        keys: `mod+${n}`,
        label: "Switch workspace 1–9",
        group: "Navigation",
        hidden: n !== 1,
        skipWhileTyping: true,
        when: () => ref.current.workspaces[n - 1] !== undefined,
        run: () => {
          const target = ref.current.workspaces[n - 1];
          if (target !== undefined) ref.current.switchTo(target.workspace);
        },
      }),
    );
    return () => {
      for (const each of unregister) each();
    };
  }, [ref]);
}

const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(`[${ITEM}]`)];
  const active = items.findIndex((item) => item === document.activeElement);
  const next = listIndexForKey(event.key, Math.max(active, 0), items.length);
  if (next === undefined || event.key === "PageUp" || event.key === "PageDown") return;
  event.preventDefault();
  items[next]?.focus();
};

/**
 * The Orchestrator layout's stand-in for the sidebar: the workspace the window is on, and in its
 * popover every workspace with its share of Needs you and its key, then the threads outside any
 * workspace.
 */
export function WorkspaceSwitcher({ className }: { className?: string }) {
  const api = useApi();
  const navigate = useNavigate();
  const workspaces = useWorkspaces();
  const inSolo = useViewSolo();
  const soloWord = useSoloWord();
  const viewed = useViewWorkspace();
  const current = inSolo ? undefined : viewed;
  const overrides = useBindingsStore((s) => s.overrides);
  const switchTo = useSwitchWorkspace();
  const [open, setOpen] = useState(false);
  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
  });

  const counts = useNeedsYouCounts().byWorkspace;
  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id as string, project.name])),
    [projects],
  );

  const openThread = (threadId: ThreadId) => {
    setOpen(false);
    useLayoutStore.getState().openThread(threadId);
    void navigate({ to: "/t/$threadId", params: { threadId } });
  };
  const name = inSolo ? (soloWord ?? "Solo") : (current?.workspace.name ?? "Threads");
  const keyed = Math.min(workspaces.length, WORKSPACE_KEYS.length);
  const firstKey = shortcutHint("workspace.switch1", overrides);
  const lastKey = shortcutHint(`workspace.switch${keyed}`, overrides);
  const switchKeys =
    keyed === 0 ? "" : keyed === 1 || !firstKey || !lastKey ? firstKey : `${firstKey}–${lastKey}`;

  return (
    <TitlebarPopover
      open={open}
      onOpenChange={setOpen}
      label="Workspaces"
      testId="workspace-switcher"
      align="start"
      className="w-72 p-1"
      onShown={(popup) =>
        (
          popup.querySelector<HTMLElement>(`[${ITEM}][aria-current="true"]`) ??
          popup.querySelector<HTMLElement>(`[${ITEM}]`)
        )?.focus()
      }
      hint={
        inSolo
          ? `Solo: ${EXPLAIN.solo}\n${withHint("Switch workspace", switchKeys)}`
          : withHint("Switch workspace", switchKeys)
      }
      trigger={
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Workspace: ${name}`}
          data-testid="workspace-switcher-button"
          data-workspaces={workspaces.length}
          onPointerEnter={inSolo ? () => seeTerm("solo") : undefined}
          onFocus={inSolo ? () => seeTerm("solo") : undefined}
          className={cn(
            "max-w-48 gap-1 px-2 text-body font-medium data-popup-open:bg-muted",
            className,
          )}
        >
          <span className="min-w-0 truncate">
            {inSolo ? <Term term="solo">{name}</Term> : name}
          </span>
          <ChevronsUpDown aria-hidden className="size-icon-chip shrink-0 text-muted-foreground" />
        </Button>
      }
    >
      <div className="flex max-h-[min(32rem,70dvh)] flex-col overflow-y-auto" onKeyDown={moveFocus}>
        {workspaces.map((state, i) => {
          const keys = i < WORKSPACE_KEYS.length ? `mod+${i + 1}` : undefined;
          const shown = keys && effectiveKeys(`workspace.switch${i + 1}`, keys, overrides);
          const count = counts.get(state.workspace.id) ?? 0;
          const here = state.workspace.id === current?.workspace.id;
          return (
            <SwitcherItem
              key={state.workspace.id}
              current={here}
              onClick={() => {
                setOpen(false);
                switchTo(state.workspace);
              }}
            >
              <Check className={cn("size-icon-row shrink-0", !here && "invisible")} />
              <span className="min-w-0 flex-1 truncate">{state.workspace.name}</span>
              {count > 0 && (
                <span
                  data-testid="workspace-ask-count"
                  aria-label={`${count} ${count === 1 ? "needs" : "need"} you`}
                  className="min-w-4 rounded-full bg-accent px-1 text-center text-caption leading-4 text-accent-foreground tabular-nums"
                >
                  {count}
                </span>
              )}
              {shown && (
                <kbd className="font-sans text-caption opacity-70">{formatKeys(shown)}</kbd>
              )}
            </SwitcherItem>
          );
        })}
        <SoloThreads
          workspaces={workspaces}
          projectNames={projectNames}
          leading={workspaces.length > 0}
          onOpen={openThread}
        />
      </div>
    </TitlebarPopover>
  );
}

const selectProjectId = (meta: { readonly projectId: string | undefined }) => meta.projectId;

function SoloThreads({
  workspaces,
  projectNames,
  leading,
  onOpen,
}: {
  workspaces: readonly WorkspaceState[];
  projectNames: ReadonlyMap<string, string>;
  leading: boolean;
  onOpen: (threadId: ThreadId) => void;
}) {
  const settle = useSettleRule();
  const workspaceIds = useMemo(
    () => new Set(workspaces.map((state) => state.workspace.id as string)),
    [workspaces],
  );
  const threadIds = useThreadsStore(
    useShallow((s) =>
      soloThreads(Object.values(s.byId), workspaceIds, settle).map((each) => each.thread.id),
    ),
  );
  const now = useNow(true, undefined, 60_000);
  return (
    <section aria-label="Solo threads" data-testid="solo-threads" className="flex flex-col">
      <h2
        className={cn(
          "flex items-center justify-between px-2 pt-1.5 pb-1 text-caption font-medium text-muted-foreground",
          leading && "mt-1 border-t border-border pt-2",
        )}
      >
        Solo threads
        <span className="tabular-nums">{threadIds.length}</span>
      </h2>
      {threadIds.map((id) => (
        <SoloThreadRow
          key={id}
          threadId={id}
          projectNames={projectNames}
          now={now}
          onOpen={onOpen}
        />
      ))}
    </section>
  );
}

function SoloThreadRow({
  threadId,
  projectNames,
  now,
  onOpen,
}: {
  threadId: ThreadId;
  projectNames: ReadonlyMap<string, string>;
  now: number;
  onOpen: (threadId: ThreadId) => void;
}) {
  const title = useThreadTitle(threadId);
  const projectId = useThreadMetaField(threadId, selectProjectId);
  const lastActivityAt = useThreadLastActivityAt(threadId);
  return (
    <SwitcherItem onClick={() => onOpen(threadId)}>
      <span className="min-w-0 flex-1 truncate">
        {threadDisplayTitle(title === undefined ? undefined : { title })}
      </span>
      <span className="max-w-20 shrink-0 truncate text-meta text-muted-foreground">
        {projectId === undefined ? undefined : projectNames.get(projectId)}
      </span>
      <span className="w-7 shrink-0 text-right text-caption text-muted-foreground tabular-nums">
        {lastActivityAt === undefined ? "" : formatRelative(lastActivityAt, now)}
      </span>
    </SwitcherItem>
  );
}

function SwitcherItem({
  current,
  onClick,
  children,
}: {
  current?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      {...{ [ITEM]: "" }}
      aria-current={current || undefined}
      onClick={onClick}
      className="flex h-7 shrink-0 items-center gap-2 rounded-(--radius-sm) px-2 text-left text-body text-foreground outline-none hover:bg-muted focus-visible:bg-muted"
    >
      {children}
    </button>
  );
}
