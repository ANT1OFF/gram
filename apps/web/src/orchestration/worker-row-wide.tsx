import type { WorkspaceId } from "@gram/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { showDoc } from "@/docs/doc-pane-store";
import { useDocs } from "@/docs/doc-queries";
import { cn } from "@/lib/utils";
import { useThreadsStore } from "@/stores/threads";
import { MockThumb } from "@/thread/mock-visuals";
import { useThreadHeadline } from "@/thread/plan-ui";

import { holdAnswer } from "./ask-answer";
import { answerRule, choiceLayout, type Ask, type AskOption } from "./ask-model";
import { useWorkspaceAsks } from "./ask-stack";
import { WorkerPrChips } from "./overview-pr-chips";
import { byAttention } from "./pr-attention";
import type { WideFootProps, WideParts } from "./worker-row";

function WideFoot({ threadId, done, ghost = false }: WideFootProps) {
  const { headline } = useThreadHeadline(threadId);
  const workspaceId = useThreadsStore((s) => s.byId[threadId]?.thread.workspaceId ?? undefined);
  const docs = useDocs(workspaceId);
  const written = (docs.data?.docs ?? []).filter((doc) => doc.authorThreadId === threadId);
  const steps = !done && headline !== undefined && headline.total > 0 ? headline : undefined;
  if (steps === undefined && written.length === 0) return null;
  return (
    <span
      aria-hidden={ghost || undefined}
      data-testid={ghost ? undefined : "overview-worker-foot"}
      className={
        ghost
          ? "invisible col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-meta"
          : "pointer-events-none absolute right-1.5 bottom-1.5 left-6 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground *:pointer-events-auto"
      }
    >
      {steps !== undefined && <PlanSteps done={steps.done} total={steps.total} />}
      {written.slice(0, DOCS_SHOWN).map((doc) =>
        ghost ? (
          <span key={doc.id} className={DOC_CHIP}>
            <FileText aria-hidden className="size-icon-chip shrink-0" />
            <span className="truncate">{doc.title}</span>
          </span>
        ) : (
          <button
            key={doc.id}
            type="button"
            data-testid="overview-worker-doc"
            data-doc-id={doc.id}
            title={`Open ${doc.title}`}
            onClick={() => {
              if (workspaceId !== undefined) showDoc(workspaceId, doc.id);
            }}
            className={cn(
              DOC_CHIP,
              "text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            <FileText aria-hidden className="size-icon-chip shrink-0" />
            <span className="truncate">{doc.title}</span>
          </button>
        ),
      )}
    </span>
  );
}

const DOCS_SHOWN = 2;

const DOC_CHIP =
  "inline-flex h-5 max-w-56 min-w-0 items-center gap-1 rounded-full border border-edge px-1.5 text-meta";

/** Its plan as a short bar of steps, the done ones filled, then "Step 2 of 4". */
export function PlanSteps({ done, total }: { done: number; total: number }) {
  const at = Math.min(done + 1, total);
  return (
    <span
      data-testid="plan-steps"
      role="img"
      aria-label={`Step ${at} of ${total}`}
      className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground"
    >
      <span aria-hidden className="flex items-center gap-0.5">
        {Array.from({ length: Math.min(total, 8) }, (_, i) => (
          <span
            key={i}
            className={cn(
              "h-0.5 w-2.5 rounded-full",
              i < done ? "bg-muted-foreground" : i === done ? "bg-primary" : "bg-border",
            )}
          />
        ))}
      </span>
      <span aria-hidden className="tabular-nums">
        Step {at} of {total}
      </span>
    </span>
  );
}

const PICTURES_SHOWN = 2;

const QUESTION_MAX = 96;

/** The question's own answers, when the row shows all there is to know before picking one. */
export const answersInRow = (ask: Ask | undefined): readonly AskOption[] => {
  if (ask?.worker === undefined || ask.description !== undefined) return NO_OPTIONS;
  const whole = ask.lead.length <= QUESTION_MAX && (ask.visuals?.options ?? []).length === 0;
  const { options } = ask;
  return whole && answerRule(options) === "pick" && choiceLayout(options) === "row"
    ? options
    : NO_OPTIONS;
};

const NO_OPTIONS: readonly AskOption[] = [];

function RowAsk({ askKey }: { askKey: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const asks = useWorkspaceAsks();
  const ask = asks.flatMap((each) => each.asks).find((each) => each.key === askKey);
  const options = answersInRow(ask);
  if (ask === undefined || options.length === 0) return <AskPictures askKey={askKey} />;
  const onMemory = (workspaceId: WorkspaceId) => {
    void queryClient.invalidateQueries({ queryKey: ["memory", workspaceId] });
    void queryClient.invalidateQueries({ queryKey: ["orchestratorLedger", workspaceId] });
  };
  return (
    <div
      role="group"
      aria-label={ask.lead}
      data-testid="work-answers"
      className="flex flex-wrap gap-1.5 pt-0.5 pb-1.5 pl-6"
    >
      {options.map((option) => (
        <Button
          key={option.label}
          size="xs"
          variant="outline"
          data-testid="work-answer"
          onClick={() => {
            const { action } = option;
            if (action.kind === "open" || action.kind === "work") return;
            holdAnswer(api, ask, option.done, action, onMemory);
          }}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

function AskPictures({ askKey }: { askKey: string }) {
  const asks = useWorkspaceAsks();
  const visuals = asks.flatMap((each) => each.asks).find((ask) => ask.key === askKey)?.visuals;
  const shown = (visuals?.options ?? [])
    .filter((option) => option.image !== undefined)
    .slice(0, PICTURES_SHOWN);
  if (visuals === undefined || shown.length === 0) return null;
  return (
    <div data-testid="overview-worker-pictures" className="flex gap-2 pt-1 pb-1.5 pl-6">
      {shown.map((option) => (
        <figure key={option.label} className="flex w-20 min-w-0 flex-col gap-0.5">
          <MockThumb threadId={visuals.threadId} path={option.image!} label={option.label} />
          <figcaption className="truncate text-caption text-muted-foreground" title={option.label}>
            {option.label}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

/** The wide row's parts, which the pane passes to `WorkerRow`. */
const CardPrs: WideParts["CardPrs"] = ({ threadId, cardPrs, chips }) => (
  <WorkerPrChips
    threadId={threadId}
    cardPrs={cardPrs}
    chips={chips}
    card={false}
    max={chips.length}
    className=""
  />
);

export const WIDE_ROW_PARTS: WideParts = {
  Foot: WideFoot,
  Ask: RowAsk,
  order: byAttention,
  CardPrs,
};
