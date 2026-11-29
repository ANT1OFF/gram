import { samePr, type ThreadId, type WorkerPr } from "@gram/contracts";
import {
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  ExternalLink,
  Eye,
  GitMerge,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { openExternalUrl } from "@/api/open-external";
import { PrMarkIcon } from "@/components/pr-marks";
import { PR_STATE_DISPLAY, prStateMarkOf } from "@/components/pr-marks-model";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PendingRing } from "@/motion";
import { useThreadRepos } from "@/orchestration/use-thread-repos";
import { useThreadsStore } from "@/stores/threads";

import { OutboundLink } from "./outbound-link";
import { sectionLines, type SectionLine } from "./pr-repos-lines";
import { mergeOrderLines, repoSectionsOf, type RepoSection } from "./pr-repos-model";
import { RefreshButton } from "./refresh-button";

const ROW = "flex min-w-0 items-center gap-2 px-2.5 phone:min-h-11";

const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The PR tab of a thread that spans repositories or has several PRs: a section per repository with
 * its PR's checks, review, local check, merge and watch, the order they merge in above them, and a
 * quiet row for a repository with none. The thread's own PR's header opens it in full (`full`, the
 * PR tab as one PR has it); another's opens on GitHub.
 */
export function PrRepos({ threadId, full }: { threadId: ThreadId; full: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <div data-testid="pr-repos-full" className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center border-b border-border px-1 py-1">
          <Button
            size="sm"
            variant="ghost"
            data-testid="pr-repos-back"
            onClick={() => setOpen(false)}
          >
            <ChevronLeft aria-hidden className="size-icon-row" />
            All pull requests
          </Button>
        </div>
        {full}
      </div>
    );
  }
  return <RepoSections threadId={threadId} onOpenOwn={() => setOpen(true)} />;
}

function RepoSections({ threadId, onOpenOwn }: { threadId: ThreadId; onOpenOwn: () => void }) {
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const git = useThreadsStore((s) => s.byId[threadId]?.git);
  const { names, ledgerPrs } = useThreadRepos(threadId);
  if (thread === undefined || names === undefined) return null;
  const sections = repoSectionsOf(thread, git, names);
  const order = mergeOrderLines(sections);
  const withPr = sections.filter((section) => section.pr !== undefined);
  const without = sections.filter((section) => section.pr === undefined);
  const count = withPr.length;
  return (
    <div data-testid="pr-repos" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border py-1 ps-2.5 pe-2 text-meta">
        <span className="min-w-0 truncate">
          <span className="font-medium text-foreground">
            {count === 1 ? "1 pull request" : `${count} pull requests`}
          </span>{" "}
          <span className="text-muted-foreground">
            {count > 0 && `in ${listed(withPr.map((section) => section.name))}`}
            {without.length > 0 &&
              `${count > 0 ? " · " : ""}none in ${listed(without.map((section) => section.name))}`}
          </span>
        </span>
        <RefreshButton
          threadId={threadId}
          label="Refresh pull requests"
          fetching={false}
          refetch={() => Promise.resolve()}
          className="ms-auto"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto text-reading">
        {order.length > 0 && <MergeOrder lines={order} />}
        {sections.map((section) => (
          <RepoSectionView
            key={section.key}
            section={section}
            babysit={section.pr?.own === true ? thread.babysit : undefined}
            ledger={ledgerPrs.find(
              (pr) =>
                section.pr?.fullRepo !== undefined &&
                samePr(pr, { repo: section.pr.fullRepo, number: section.pr.number }),
            )}
            onOpenOwn={onOpenOwn}
          />
        ))}
      </div>
    </div>
  );
}

function MergeOrder({ lines }: { lines: readonly string[] }) {
  return (
    <section
      data-testid="pr-merge-order"
      aria-label="Merge order"
      className="mx-3 my-2 flex flex-col gap-1 rounded-(--radius-md) border border-edge px-2.5 py-2 text-meta"
    >
      <h4 className="flex items-center gap-1.5 text-body font-medium">
        <GitMerge aria-hidden className="size-icon-row text-muted-foreground" />
        Merge order
      </h4>
      <ul className="flex flex-col gap-0.5 text-muted-foreground">
        {lines.map((line) => (
          <li key={line} data-testid="pr-merge-order-line">
            {line}
          </li>
        ))}
      </ul>
    </section>
  );
}

function RepoSectionView({
  section,
  babysit,
  ledger,
  onOpenOwn,
}: {
  section: RepoSection;
  babysit: Parameters<typeof sectionLines>[1]["babysit"];
  ledger: WorkerPr | undefined;
  onOpenOwn: () => void;
}) {
  const api = useApi();
  const [folded, setFolded] = useState(false);
  const pr = section.pr;
  if (pr === undefined) {
    return (
      <section
        data-testid="pr-repo"
        data-repo={section.name}
        aria-label={section.name}
        className="border-b border-border"
      >
        <div className={cn(ROW, "h-9 text-muted-foreground")}>
          <ChevronRight aria-hidden className="size-icon-chip shrink-0" />
          <span className="font-medium">{section.name}</span>
          <span className="ms-auto min-w-0 truncate text-meta">
            No pull request{section.branch === undefined ? "" : ` · ${section.branch}`}
          </span>
        </div>
      </section>
    );
  }
  const state = prStateMarkOf(pr.facts ?? {});
  const display = PR_STATE_DISPLAY[state.kind];
  const open = () => (pr.own ? onOpenOwn() : pr.url && void openExternalUrl(api, pr.url));
  const lines = sectionLines(pr, { babysit, ledger });
  return (
    <section
      data-testid="pr-repo"
      data-repo={section.name}
      data-pr={pr.number}
      aria-label={section.name}
      className="border-b border-border"
    >
      <div className={cn(ROW, "h-9 border-b border-border bg-surface-2")}>
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={folded ? `Show ${section.name}` : `Fold ${section.name}`}
          onClick={() => setFolded(!folded)}
          className="-ms-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-icon-chip transition-transform duration-(--dur-fast)",
              !folded && "rotate-90",
            )}
          />
        </button>
        <button
          type="button"
          data-testid="pr-repo-open"
          title={pr.own ? "Open this pull request in full" : "Open on GitHub"}
          onClick={open}
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="shrink-0 font-semibold">{section.name}</span>
          <span
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-full bg-current/10 py-0.5 ps-1.5 pe-2 text-meta font-medium",
              display.tone,
            )}
          >
            <display.icon aria-hidden className="size-icon-chip" />
            {state.word}
          </span>
          <span className="font-mono text-meta text-muted-foreground tabular-nums">
            #{pr.number}
          </span>
          {pr.additions !== undefined && pr.deletions !== undefined && (
            <span className="ms-auto shrink-0 font-mono text-meta tabular-nums phone:hidden">
              <span className="text-success">+{pr.additions.toLocaleString("en")}</span>{" "}
              <span className="text-destructive">−{pr.deletions.toLocaleString("en")}</span>
            </span>
          )}
        </button>
        {pr.url !== undefined && (
          <OutboundLink
            href={pr.url}
            title="Open on GitHub"
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ExternalLink aria-hidden className="size-icon-row" />
            <span className="sr-only">Open on GitHub</span>
          </OutboundLink>
        )}
      </div>
      {!folded && (
        <>
          {(pr.title !== undefined || pr.headRef !== undefined) && (
            <div className="flex flex-col gap-0.5 px-3 pt-1.5 phone:hidden">
              {pr.title !== undefined && (
                <span className="font-medium text-pretty">{pr.title}</span>
              )}
              {pr.headRef !== undefined && (
                <span className="truncate font-mono text-meta text-muted-foreground">
                  {pr.baseRef === undefined ? pr.headRef : `${pr.baseRef} ← ${pr.headRef}`}
                </span>
              )}
            </div>
          )}
          {lines.length > 0 && (
            <ul className="flex flex-col px-1 pt-1 pb-1.5">
              {lines.map((line) => (
                <LineRow key={line.key} line={line} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

const OWN_MARK = {
  running: { icon: PendingRing, tone: "text-status-working" },
  passed: { icon: CircleCheck, tone: "text-success" },
  failed: { icon: CircleX, tone: "text-destructive" },
  watching: { icon: Eye, tone: "text-muted-foreground" },
} as const;

function LineRow({ line }: { line: SectionLine }) {
  const own = "own" in line.mark ? OWN_MARK[line.mark.own] : undefined;
  return (
    <li
      data-testid="pr-repo-line"
      data-line={line.key}
      className="grid min-h-7 grid-cols-[1rem_5.5rem_minmax(0,1fr)] items-center gap-x-2 rounded-sm px-2 phone:min-h-10"
    >
      <span className="flex justify-center">
        {"group" in line.mark ? (
          <PrMarkIcon group={line.mark.group} mark={line.mark.mark} className="size-icon-row" />
        ) : (
          own !== undefined && <own.icon aria-hidden className={cn("size-icon-row", own.tone)} />
        )}
      </span>
      <span className="text-meta text-muted-foreground">{line.label}</span>
      <span
        className="min-w-0 truncate"
        title={[line.value, line.more].filter(Boolean).join(" · ")}
      >
        {line.value}
        {line.more !== undefined && (
          <span className="text-meta text-muted-foreground"> · {line.more}</span>
        )}
      </span>
    </li>
  );
}
