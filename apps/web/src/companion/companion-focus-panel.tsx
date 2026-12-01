import type { ThreadId } from "@gram/contracts";
import { Globe, RefreshCw } from "lucide-react";
import { useState } from "react";

import { useApi } from "@/api/context";
import { openContentUrl } from "@/api/open-external";
import { Button } from "@/components/ui/button";
import { useLatest, useSubscription } from "@/lib/effects";
import { notificationTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Spinner } from "@/motion";

import { askAbout, itemSections, type ShownItems } from "./companion-focus";
import { isStale, useFocusItems, type FocusThread } from "./companion-focus-thread";
import type { OpenItem } from "./open-items";

const itemTime = (at: string | undefined): string | undefined => {
  if (at === undefined) return undefined;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? undefined : notificationTime(ms);
};

function ItemRow({
  item,
  source,
  open,
  onOpen,
  onAsk,
}: {
  item: OpenItem;
  source: string;
  open: boolean;
  onOpen: () => void;
  onAsk: () => void;
}) {
  const api = useApi();
  const when = itemTime(item.at);
  return (
    <li className="flex flex-col">
      <button
        type="button"
        data-testid="companion-focus-item"
        data-kind={item.kind}
        aria-expanded={open}
        onClick={onOpen}
        className="grid grid-cols-[0.5rem_1fr_auto] items-start gap-2 rounded-sm px-1.5 py-1 text-left hover:bg-surface-2"
      >
        <span
          aria-hidden
          className={cn(
            "mt-1.5 size-2 rounded-full",
            item.kind === "failed"
              ? "bg-destructive"
              : item.kind === "waiting" || item.kind === "approval"
                ? "bg-status-needs-mark"
                : "bg-muted-foreground",
          )}
        />
        <span className="flex min-w-0 flex-col">
          <span className="text-body">{item.title}</span>
          {item.detail !== undefined && (
            <span className={cn("text-meta text-muted-foreground", !open && "truncate")}>
              {item.detail}
            </span>
          )}
        </span>
        {when !== undefined && (
          <span className="font-mono text-meta text-subtle tabular-nums">{when}</span>
        )}
      </button>
      {open && (
        <div className="flex flex-wrap gap-1.5 pb-1 pl-6">
          {item.link !== undefined && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="companion-focus-open"
              onClick={() => void openContentUrl(api, item.link!)}
            >
              Open in {source}
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="companion-focus-ask"
            onClick={onAsk}
          >
            Ask about it
          </Button>
        </div>
      )}
    </li>
  );
}

const keyOf = (item: OpenItem, index: number) => item.ref ?? `${item.title}#${index}`;

function Items({
  shown,
  source,
  threadId,
}: {
  shown: ShownItems;
  source: string;
  threadId: ThreadId;
}) {
  const api = useApi();
  const [opened, setOpened] = useState<string | undefined>(undefined);
  return (
    <div className="flex flex-col gap-2">
      {itemSections(shown.items).map((section) => (
        <section key={section.title} className="flex flex-col" aria-label={section.title}>
          <h3 className="flex justify-between px-1.5 text-meta text-muted-foreground">
            <span>{section.title}</span>
            <span className="tabular-nums">{section.items.length}</span>
          </h3>
          <ul className="flex flex-col">
            {section.items.map((item, index) => {
              const key = keyOf(item, index);
              return (
                <ItemRow
                  key={key}
                  item={item}
                  source={source}
                  open={opened === key}
                  onOpen={() => setOpened(opened === key ? undefined : key)}
                  onAsk={() =>
                    void api
                      .send(threadId, { text: `${askAbout(item)}what is it, and what can I do?` })
                      .catch((error: unknown) => console.error("companion: focus ask", error))
                  }
                />
              );
            })}
          </ul>
        </section>
      ))}
      {(shown.more ?? 0) > 0 && (
        <span className="px-1.5 text-meta text-subtle">
          {shown.more} more in {source}
        </span>
      )}
      {(shown.notChecked?.length ?? 0) > 0 && (
        <span className="px-1.5 text-meta text-subtle">
          Not checked: {shown.notChecked?.join(", ")}
        </span>
      )}
    </div>
  );
}

function ShownFor({ focus, threadId }: { focus: FocusThread; threadId: ThreadId }) {
  const shown = useFocusItems(threadId);
  const latest = useLatest({ shown, focus });
  const { loaded } = shown;
  useSubscription(() => {
    const now = latest.current;
    if (loaded && !now.focus.busy && isStale(now.shown, Date.now())) now.focus.refresh();
    return undefined;
  }, [latest, loaded]);
  return (
    <>
      <FocusHead focus={focus} readAt={shown.readAt} />
      {shown.items === undefined ? (
        <span className="px-1.5 text-meta text-muted-foreground">
          {focus.busy ? `Reading ${focus.source.name}…` : "Nothing read yet."}
        </span>
      ) : (
        <Items shown={shown.items} source={focus.source.name} threadId={threadId} />
      )}
    </>
  );
}

function FocusHead({ focus, readAt }: { focus: FocusThread; readAt: number | undefined }) {
  return (
    <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
      <Globe aria-hidden className="size-icon-chip" />
      <strong className="truncate text-foreground">{focus.source.name}</strong>
      <span className="rounded-full border border-edge px-1.5 text-subtle">read-only</span>
      <span className="flex-1" />
      {readAt !== undefined && (
        <span className="font-mono tabular-nums" title="Read at">
          {notificationTime(readAt)}
        </span>
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label={`Read ${focus.source.name} again`}
        data-testid="companion-focus-refresh"
        disabled={focus.busy}
        onClick={focus.refresh}
      >
        {focus.busy ? <Spinner aria-hidden /> : <RefreshCw aria-hidden />}
      </Button>
    </div>
  );
}

/**
 * The focus's open items above the chat: what waits on the person in the source, failed and
 * running work, each opening the source's own page or asking about it. Nothing here acts on the
 * source.
 */
export function FocusPanel({ focus }: { focus: FocusThread }) {
  const { threadId } = focus;
  const latest = useLatest(focus);
  const missing = threadId === undefined;
  useSubscription(() => {
    if (missing && !latest.current.busy) latest.current.refresh();
    return undefined;
  }, [latest, missing]);
  return (
    <div data-testid="companion-focus" className="flex flex-col gap-1.5">
      {threadId === undefined ? (
        <>
          <FocusHead focus={focus} readAt={undefined} />
          <span className="px-1.5 text-meta text-muted-foreground">
            {focus.error ?? `Reading ${focus.source.name}…`}
          </span>
        </>
      ) : (
        <ShownFor key={threadId} focus={focus} threadId={threadId} />
      )}
      {focus.error !== undefined && threadId !== undefined && (
        <span className="px-1.5 text-meta text-destructive">{focus.error}</span>
      )}
    </div>
  );
}

/** The line under the chat in a focus, saying what still asks. */
export function FocusFoot({ name }: { name: string }) {
  return (
    <p className="px-1 text-meta text-subtle">
      Reads only. Anything that changes {name} asks you first.
    </p>
  );
}
