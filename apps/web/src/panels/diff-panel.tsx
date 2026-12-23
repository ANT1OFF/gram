import {
  DIFF_TOO_LARGE_NOTE,
  type Diff,
  type DiffFile,
  type DiffScope,
  type ThreadId,
  type TurnId,
} from "@gram/contracts";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { GitBranch, History } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { useApi } from "@/api/context";
import { errorMessage, folderProblem, isNotFound } from "@/api/errors";
import { Hint } from "@/components/hint";
import { Button } from "@/components/ui/button";
import { QueryError } from "@/components/not-available";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useShortcut } from "@/keyboard/registry";
import { radioGroupKeyDown } from "@/lib/list-keys";
import { useStableSelector } from "@/lib/use-stable";
import { cn } from "@/lib/utils";
import { NumberTicker, SegmentSlab } from "@/motion";
import { SEGMENT_SLAB, SEGMENT_TRACK } from "@/lib/selection";
import { useThreadFeed } from "@/stores/feeds";
import { useLayoutStore, type DiffLayout, type PanelTarget } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";

import { DiffChunkSourceContext } from "./diff-chunks";
import { useDiffFileActions } from "./diff-file-actions";
import { DiffFileList, type DiffFocus } from "./diff-files";
import { DiffRepoLabel } from "./diff-repo-label";
import { DiffViewControls } from "./diff-view-controls";
import { DiffReviewContext, useDiffReviewState } from "./diff-review";
import { DiffTree } from "./diff-tree";
import { treeOrder } from "./diff-tree-model";
import { checkoutRelative } from "./files/files-store";
import { FolderMissing } from "./folder-missing";
import { PanelMessage } from "./panel-message";
import { keptDiff } from "./kept-diff";
import { countHunks } from "./patch";
import { RefreshButton } from "./refresh-button";
import { reviewKind, reviewTree } from "./review-order";
import { type BranchShownBecause, DiffBranchNote } from "./diff-branch-note";
import { BRANCH_TARGET, sameTurnOptions, targetTurnId, turnOptions } from "./turn-diff";
import { useViewed, type Viewed } from "./use-viewed";

const SCOPES = [
  { kind: "uncommitted", label: "Uncommitted" },
  { kind: "branch", label: "Branch" },
  { kind: "turn", label: "Turn" },
] as const;
type ScopeKind = (typeof SCOPES)[number]["kind"];

const SWITCH_BACK_FRESH_MS = 30_000;

const SPLIT_VIEW_MIN_WIDTH = 560;
const TREE_BESIDE_MIN_WIDTH = 720;
const SMALL_PATCH_FILES = 3;
const TREE_WIDTH = 208;
const NO_FILES: readonly DiffFile[] = [];

function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

let jumpSeq = 0;

/**
 * The thread's working-tree, branch or per-turn diff; refetches whenever `git.state` reports new
 * changes, or on Refresh. Until the user picks a scope it follows the tree: Uncommitted while there
 * are uncommitted changes, Branch, selected and noted, once a clean tree's branch is ahead of its
 * base (a commit that empties the tree included). Uncommitted picked on a clean tree says so and
 * offers the branch. An agent's diff target is focused once the diff has loaded; a `turn:<id>` target
 * selects that turn instead. Unified or split and the file tree are the user's choice, remembered;
 * split falls back to unified while the panel is too narrow for it.
 */
export function DiffPanel({
  threadId,
  prLink = false,
}: {
  threadId: ThreadId;
  /** The PR tab sits beside this diff, so an empty diff can offer the thread's PR. */
  prLink?: boolean;
}) {
  const api = useApi();
  const rootRef = useRef<HTMLDivElement>(null);
  const width = useWidth(rootRef);
  const scopeSlab = useId();
  const layout = useLayoutStore((s) => s.diffLayout);
  const setLayout = useLayoutStore((s) => s.setDiffLayout);
  const treeShown = useLayoutStore((s) => s.diffTreeShown);
  const toggleTree = useLayoutStore((s) => s.toggleDiffTree);
  const wrap = useLayoutStore((s) => s.diffWrap);
  const toggleWrap = useLayoutStore((s) => s.toggleDiffWrap);
  const ignoreWhitespace = useLayoutStore((s) => s.diffIgnoreWhitespace);
  const toggleIgnoreWhitespace = useLayoutStore((s) => s.toggleDiffIgnoreWhitespace);
  const diffStamp = useThreadsStore((s) => {
    const git = s.byId[threadId]?.git;
    return git === undefined
      ? null
      : `${git.changesToken}:${git.base ?? ""}:${git.behindBase}:${git.aheadBase}`;
  });
  const turns = useThreadFeed(
    threadId,
    useStableSelector((s) => turnOptions(s.messages), sameTurnOptions),
  );
  const [chosen, setChosen] = useState<ScopeKind>();
  const [forPush, setForPush] = useState(false);
  const setScope = (kind: ScopeKind) => {
    setForPush(false);
    setChosen(kind);
  };
  const branchAhead = useThreadsStore((s) => {
    const git = s.byId[threadId]?.git;
    return git !== undefined && git.changedFiles === 0 && git.aheadBase > 0;
  });
  const [fellBackAt, setFellBackAt] = useState<string | null>();
  const autoScope: ScopeKind =
    branchAhead || (fellBackAt !== undefined && fellBackAt === diffStamp)
      ? "branch"
      : "uncommitted";
  const scope = chosen ?? autoScope;
  const [picked, setPicked] = useState<TurnId>();
  const turnId = picked ?? turns[0]?.turnId;
  const diffScope: DiffScope | undefined =
    scope !== "turn"
      ? { kind: scope }
      : turnId === undefined
        ? undefined
        : { kind: "turn", turnId };
  const diffKey = [
    "git.diff",
    threadId,
    scope,
    scope === "turn" ? (turnId ?? null) : null,
    diffStamp,
  ] as const;
  const query = useQuery({
    queryKey: [...diffKey, ignoreWhitespace],
    placeholderData: keptDiff(diffKey),
    queryFn: () =>
      ignoreWhitespace
        ? api.gitDiff(threadId, diffScope!, { ignoreWhitespace })
        : api.gitDiff(threadId, diffScope!),
    enabled: diffScope !== undefined,
    staleTime: diffStamp === null ? 0 : SWITCH_BACK_FRESH_MS,
    retry: false,
  });
  if (
    chosen === undefined &&
    scope === "uncommitted" &&
    query.data?.base !== undefined &&
    !query.isPlaceholderData &&
    fellBackAt !== diffStamp
  ) {
    setFellBackAt(diffStamp);
  }
  const branchNote: BranchShownBecause | undefined =
    scope !== "branch" ? undefined : chosen === undefined ? "clean" : forPush ? "push" : undefined;
  const treeFits = width >= TREE_BESIDE_MIN_WIDTH;
  const fileCount = query.data?.files?.length ?? 0;
  const diffFiles =
    diffScope === undefined || branchInstead(scope, query.data) ? undefined : query.data?.files;
  const summary =
    diffFiles === undefined || diffFiles.length === 0
      ? undefined
      : {
          files: diffFiles.length,
          additions: diffFiles.reduce((sum, f) => sum + f.additions, 0),
          deletions: diffFiles.reduce((sum, f) => sum + f.deletions, 0),
        };
  const viewed = useViewed(
    threadId,
    `${scope === "turn" ? `turn:${turnId ?? ""}` : scope}${ignoreWhitespace ? ":w" : ""}`,
    diffFiles ?? NO_FILES,
    diffStamp ?? "",
  );
  const smallPatch = fileCount <= SMALL_PATCH_FILES;
  const branch = diffScope === undefined ? undefined : query.data?.branch;
  const compared = scope === "uncommitted" ? undefined : query.data?.base?.replace(/^origin\//, "");
  const [smallTreeOpen, setSmallTreeOpen] = useState(false);
  const treeOpen = smallPatch ? smallTreeOpen : treeShown;
  const treeBeside = treeOpen && treeFits && fileCount > 1;
  const splitFits = width - (treeBeside ? TREE_WIDTH : 0) >= SPLIT_VIEW_MIN_WIDTH;
  const refetch = () => (diffScope === undefined ? Promise.resolve() : query.refetch());
  const request = useLayoutStore((s) => s.panelTargets.diff);
  const consumePanelTarget = useLayoutStore((s) => s.consumePanelTarget);
  const pending = request?.threadId === threadId ? request : undefined;
  const pendingTurn = pending === undefined ? undefined : targetTurnId(pending.target);
  const pendingBranch = pending?.target === BRANCH_TARGET;
  const pendingScope = pendingTurn !== undefined || pendingBranch;
  const settled = !query.isPending;

  const [appliedTarget, setAppliedTarget] = useState<number>();
  if (pending !== undefined && pendingScope && pending.id !== appliedTarget) {
    setAppliedTarget(pending.id);
    if (pendingTurn === undefined) {
      setChosen("branch");
      setForPush(true);
    } else {
      setScope("turn");
      setPicked(pendingTurn);
    }
  }
  useEffect(() => {
    if (pending !== undefined && pendingScope) consumePanelTarget("diff", pending.id);
  }, [pending, pendingScope, consumePanelTarget]);

  useEffect(() => {
    if (pending && !pendingScope && settled) consumePanelTarget("diff", pending.id);
  }, [pending, pendingScope, settled, consumePanelTarget]);

  return (
    <div
      ref={rootRef}
      data-testid="diff-panel"
      data-layout={layout === "split" && splitFits ? "split" : "unified"}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="@container/diffbar shrink-0 border-b border-border px-2 py-1.5 text-meta">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div
            role="radiogroup"
            aria-label="Diff scope"
            className={SEGMENT_TRACK}
            onKeyDown={(event) =>
              radioGroupKeyDown(
                event,
                SCOPES.map((option) => option.kind),
                scope,
                setScope,
              )
            }
          >
            {SCOPES.map((option) => (
              <button
                key={option.kind}
                type="button"
                role="radio"
                aria-checked={scope === option.kind}
                tabIndex={scope === option.kind ? 0 : -1}
                onClick={() => setScope(option.kind)}
                className="relative flex h-6 items-center rounded-md px-2 text-body text-muted-foreground transition-colors duration-(--dur-fast) outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-checked:text-foreground"
              >
                {scope === option.kind && (
                  <SegmentSlab group={scopeSlab} className={SEGMENT_SLAB} />
                )}
                {option.label}
              </button>
            ))}
          </div>
          <div
            data-testid="diff-holds"
            className="flex min-w-0 items-center gap-x-2 empty:hidden @max-2xl/diffbar:order-last @max-2xl/diffbar:basis-full @2xl/diffbar:flex-1"
          >
            <DiffRepoLabel threadId={threadId} />
            {summary !== undefined && (
              <span
                data-testid="diff-summary"
                data-files={summary.files}
                className="flex items-baseline gap-1.5 text-body whitespace-nowrap tabular-nums"
              >
                <span className="font-medium">
                  <NumberTicker value={summary.files} /> {summary.files === 1 ? "file" : "files"}
                </span>
                <span className="font-mono text-meta text-success">
                  +<NumberTicker value={summary.additions} />
                </span>
                <span className="font-mono text-meta text-destructive">
                  −<NumberTicker value={summary.deletions} />
                </span>
              </span>
            )}
            {summary !== undefined && viewed.count > 0 && (
              <span
                data-testid="diff-viewed"
                className="text-body whitespace-nowrap text-muted-foreground tabular-nums"
              >
                {viewed.count} of {summary.files} viewed
              </span>
            )}
            {branch !== undefined && (
              <Hint
                label={compared === undefined ? branch : `${branch}, comparing to ${compared}`}
                side="bottom"
                render={
                  <span
                    data-testid="diff-branch"
                    className="flex min-w-0 items-center gap-1 font-mono text-meta text-muted-foreground"
                  />
                }
              >
                <GitBranch aria-hidden className="size-icon-chip shrink-0" />
                <span className="truncate">{branch}</span>
                {compared !== undefined && (
                  <span className="shrink-0 font-sans">vs {compared}</span>
                )}
              </Hint>
            )}
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-1">
            {scope === "turn" && turnId !== undefined && (
              <Select
                value={turnId}
                onValueChange={(value) => {
                  if (value !== null) setPicked(value);
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Turn"
                  title={turns.find((turn) => turn.turnId === turnId)?.label}
                  className="max-w-56 min-w-0 text-meta"
                >
                  <SelectValue>
                    {turns.find((turn) => turn.turnId === turnId)?.label ?? "Turn"}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="end">
                  {turns.map((turn) => (
                    <SelectItem key={turn.turnId} value={turn.turnId} className="text-meta">
                      {turn.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <DiffViewControls
              layout={layout}
              onLayout={setLayout}
              splitFits={splitFits}
              wrap={wrap}
              onWrap={toggleWrap}
              ignoreWhitespace={ignoreWhitespace}
              onIgnoreWhitespace={toggleIgnoreWhitespace}
              tree={
                treeFits && fileCount > 1
                  ? {
                      open: treeOpen,
                      toggle: smallPatch ? () => setSmallTreeOpen((open) => !open) : toggleTree,
                    }
                  : undefined
              }
            />
            <RefreshButton
              threadId={threadId}
              label="Refresh diff"
              fetching={query.isFetching}
              refetch={refetch}
            />
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {diffScope === undefined ? (
          <PanelMessage icon={History}>No turns to show yet</PanelMessage>
        ) : (
          <DiffBody
            threadId={threadId}
            scope={scope}
            branchNote={branchNote}
            onScope={setScope}
            prLink={prLink}
            diffScope={diffScope}
            query={query}
            layout={layout === "split" && splitFits ? "split" : "unified"}
            wrap={wrap}
            ignoreWhitespace={ignoreWhitespace}
            tree={treeBeside ? "beside" : undefined}
            panelRef={rootRef}
            viewed={viewed}
            {...(pending && !pendingScope ? { request: pending } : {})}
          />
        )}
      </div>
    </div>
  );
}

function DiffBody({
  threadId,
  scope,
  branchNote,
  onScope,
  prLink,
  diffScope,
  query,
  layout,
  wrap,
  ignoreWhitespace,
  tree,
  panelRef,
  viewed,
  request,
}: {
  threadId: ThreadId;
  scope: ScopeKind;
  branchNote: BranchShownBecause | undefined;
  onScope: (scope: ScopeKind) => void;
  prLink: boolean;
  diffScope: DiffScope | undefined;
  query: UseQueryResult<Diff>;
  layout: DiffLayout;
  wrap: boolean;
  ignoreWhitespace: boolean;
  tree: "beside" | undefined;
  panelRef: RefObject<HTMLElement | null>;
  viewed: Viewed;
  request?: PanelTarget;
}) {
  const { root, actions, dragOf } = useDiffFileActions(threadId);
  const review = useDiffReviewState(threadId, query.data);
  const starting = useThreadsStore((s) => s.byId[threadId]?.status === "starting");
  const focusPath = request && checkoutRelative(request.target, root);
  const prNumber = useThreadsStore((s) => s.byId[threadId]?.git?.pr?.number);
  const requestPanel = useLayoutStore((s) => s.requestPanel);
  const chunkSource =
    diffScope === undefined ? undefined : { threadId, scope: diffScope, ignoreWhitespace };
  const nodes = useMemo(() => reviewTree(query.data?.files ?? []), [query.data]);
  const files = useMemo(() => treeOrder(nodes), [nodes]);
  const hunks = useMemo(
    () =>
      files.flatMap((file, position) =>
        file.binary || file.tooLarge
          ? []
          : Array.from({ length: countHunks(file.patch) }, (_, hunk) => ({
              path: file.path,
              hunk,
              position,
            })),
      ),
    [files],
  );
  const [jump, setJump] = useState<DiffFocus & { index?: number }>();
  const [seenRequest, setSeenRequest] = useState(request?.id);
  const [jumpHunks, setJumpHunks] = useState(hunks);
  if (hunks !== jumpHunks) {
    setJumpHunks(hunks);
    setJump(undefined);
  }
  if (request?.id !== seenRequest) {
    setSeenRequest(request?.id);
    if (request !== undefined) setJump(undefined);
  }
  const stepHunk = (delta: 1 | -1) => {
    const from = jump?.index;
    const index =
      from === undefined
        ? delta === 1
          ? 0
          : hunks.length - 1
        : delta === 1
          ? Math.floor(from) + 1
          : Math.ceil(from) - 1;
    const target = hunks[index];
    if (!target) return;
    setJump({ path: target.path, hunk: target.hunk, index, key: --jumpSeq });
  };
  const jumpToFile = (path: string) => {
    const position = files.findIndex((file) => file.path === path);
    const next = hunks.findIndex((h) => h.position >= position);
    setJump({ path, key: --jumpSeq, index: (next === -1 ? hunks.length : next) - 0.5 });
  };
  const unviewed = (path: string | undefined) =>
    path !== undefined && files.some((f) => f.path === path) && viewed.of(path) !== "viewed";
  const setViewed = (path: string, on: boolean) => {
    viewed.set(path, on);
    if (!on) return;
    const at = files.findIndex((file) => file.path === path);
    const next = [...files.slice(at + 1), ...files.slice(0, at)].find(
      (file) => unviewed(file.path) && reviewKind(file.path) !== "generated",
    );
    if (next !== undefined) jumpToFile(next.path);
  };
  const viewNext = () => {
    const focused = document.activeElement?.closest<HTMLElement>("[data-testid=diff-file]");
    const path = [focused?.dataset["path"], jump?.path, ...files.map((file) => file.path)].find(
      unviewed,
    );
    if (path !== undefined) setViewed(path, true);
  };
  const inPanel = () => panelRef.current?.contains(document.activeElement) === true;
  useShortcut(
    {
      id: "diff.nextHunk",
      keys: "n",
      label: "Next change in the diff",
      group: "Navigation",
      focusScope: inPanel,
      run: () => stepHunk(1),
    },
    hunks.length > 0,
  );
  useShortcut(
    {
      id: "diff.previousHunk",
      keys: "p",
      label: "Previous change in the diff",
      group: "Navigation",
      focusScope: inPanel,
      run: () => stepHunk(-1),
    },
    hunks.length > 0,
  );
  useShortcut(
    {
      id: "diff.viewed",
      keys: "v",
      label: "Mark the file viewed and go to the next",
      group: "Navigation",
      focusScope: inPanel,
      run: viewNext,
    },
    files.length > 0,
  );

  if (query.isPending) return <PanelMessage loading>Loading diff…</PanelMessage>;
  if (query.isError) {
    const problem = folderProblem(query.error);
    if (problem) return <FolderMissing threadId={threadId} problem={problem} />;
    if (isNotFound(query.error)) {
      return <PanelMessage>{errorMessage(query.error)}</PanelMessage>;
    }
    return <QueryError error={query.error} feature="The diff" />;
  }
  const diff = query.data;
  if (!diff.repo) return <PanelMessage>Not a git repository</PanelMessage>;
  const branchBase = branchInstead(scope, diff) ? diff.base?.replace(/^origin\//, "") : undefined;
  if (branchBase !== undefined) {
    return (
      <EmptyDiff action={{ label: `Show branch vs ${branchBase}`, run: () => onScope("branch") }}>
        No uncommitted changes{diff.branch ? ` on ${diff.branch}` : ""}
      </EmptyDiff>
    );
  }
  if (files.length === 0) {
    const base = diff.base?.replace(/^origin\//, "");
    if (starting) {
      return (
        <p data-testid="diff-empty" className="px-3 py-2 text-meta text-muted-foreground">
          No changes yet: the agent is starting.
        </p>
      );
    }
    if (diff.note === DIFF_TOO_LARGE_NOTE) {
      return (
        <p data-testid="diff-empty" className="px-3 py-2 text-meta text-muted-foreground">
          These changes are too large to list here. Read them in your editor or a terminal with git
          diff.
        </p>
      );
    }
    const prFiles =
      prNumber !== undefined && prLink && scope !== "turn"
        ? {
            label: `Open PR #${prNumber}`,
            run: () => requestPanel({ threadId, panel: "pr" }, threadId),
          }
        : undefined;
    return (
      <EmptyDiff note={diff.note} action={prFiles}>
        No {scope === "uncommitted" ? "uncommitted " : ""}changes
        {diff.branch ? ` on ${diff.branch}` : ""}
        {base && scope !== "uncommitted" ? ` against ${base}` : ""}
        {ignoreWhitespace ? ", ignoring whitespace" : ""}
      </EmptyDiff>
    );
  }
  const focus: DiffFocus | undefined =
    jump ?? (request && focusPath ? { path: focusPath, key: request.id } : undefined);
  const withTree = tree !== undefined && files.length > 1;

  return (
    <>
      {branchNote !== undefined && <DiffBranchNote because={branchNote} base={diff.base} />}
      {diff.note && (
        <p className="shrink-0 px-3 pb-2 text-meta text-muted-foreground">{diff.note}</p>
      )}
      <div
        className={cn(
          "flex min-h-0 flex-1 border-t border-border",
          withTree ? "flex-row" : "flex-col",
        )}
      >
        {withTree && (
          <DiffTree
            nodes={nodes}
            selected={focus?.path}
            onJump={jumpToFile}
            viewed={viewed}
            className="w-52 shrink-0 overflow-y-auto border-r border-border"
            dragOf={dragOf}
          />
        )}
        <div data-testid="diff-files" className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <DiffReviewContext value={review}>
            <DiffChunkSourceContext value={chunkSource}>
              <DiffFileList
                files={files}
                layout={layout}
                wrap={wrap}
                {...actions}
                focus={focus}
                viewed={viewed}
                onViewed={setViewed}
              />
            </DiffChunkSourceContext>
          </DiffReviewContext>
        </div>
      </div>
    </>
  );
}

const branchInstead = (scope: ScopeKind, diff: Pick<Diff, "base"> | undefined): boolean =>
  scope === "uncommitted" && diff?.base !== undefined;

function EmptyDiff({
  note,
  action,
  children,
}: {
  note?: string | undefined;
  action?: { label: string; run: () => void } | undefined;
  children: ReactNode;
}) {
  return (
    <div className="px-3 py-2">
      <p data-testid="diff-empty" className="text-meta text-muted-foreground">
        {children}
      </p>
      {note && <p className="pt-1 text-meta text-muted-foreground">{note}</p>}
      {action && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="diff-empty-action"
          className="mt-2"
          onClick={action.run}
        >
          {action.label}
        </Button>
      )}
    </div>
  );
}
