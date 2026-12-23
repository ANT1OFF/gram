import type { HostId, Thread } from "@gram/contracts";
import { effectiveCheckout } from "@gram/contracts";

import { Hint } from "@/components/hint";
import { useEmbedShell, useMachineNoun } from "@/embed/store";
import { cn } from "@/lib/utils";

import { AwaitingMachineChip } from "./awaiting-machine";
import { sentMark, threadHost } from "./machine-mark";
import { MarkGlyph, useMachineMark } from "./machine-marker";

/**
 * Where a thread on another machine runs, in the pane header: the machine's name, and that it is
 * offline when it is, with its folder there and its state on hover. A hosted machine nobody named
 * goes unnamed, and unsaid while it is online. Nothing for a thread on this machine; for one
 * started before its machine, that the machine is starting or that none came
 * (`AwaitingMachineChip`).
 */
export function MachineChip({ thread, className }: { thread: Thread; className?: string }) {
  const hostId = threadHost(thread);
  const unsaid = useEmbedShell(
    (s) =>
      s.threadsPage.places?.some(
        (each) => each.machine === "hidden" && each.ids.includes(thread.id),
      ) === true,
  );
  if (thread.awaitingMachine !== undefined) return <AwaitingMachineChip thread={thread} />;
  if (unsaid) return null;
  if (thread.sentTo !== undefined) return <SentChip thread={thread} className={className} />;
  if (hostId === undefined) return null;
  return <PlacedChip hostId={hostId} path={effectiveCheckout(thread).path} className={className} />;
}

function PlacedChip({
  hostId,
  path,
  className,
}: {
  hostId: HostId;
  path: string;
  className?: string | undefined;
}) {
  const mark = useMachineMark(hostId);
  const noun = useMachineNoun();
  if (mark === undefined) return null;
  const unnamed = mark.machineId !== undefined;
  if (unnamed && mark.state === undefined) return null;
  const name = mark.name ?? "another machine";
  const where = `Runs on ${name} in ${path}`;
  const [, ...state] = mark.hint.split("\n");
  const label = [where, ...state].join("\n");
  const { hosted: _namedBesideItInstead, ...plain } = mark;
  return (
    <Hint
      label={label}
      side="bottom"
      render={
        <span
          data-testid="pane-machine"
          data-machine-state={mark.state ?? "online"}
          role="img"
          aria-label={mark.state === undefined ? where : `${where}, ${mark.state}`}
          className={cn(
            "flex max-w-full min-w-0 items-center gap-1 text-meta",
            mark.state === undefined ? "text-muted-foreground" : "text-foreground",
            className,
          )}
        />
      }
    >
      <MarkGlyph mark={plain} className="size-icon-chip shrink-0" />
      <span className="flex h-lh min-w-0 flex-wrap gap-x-1 overflow-hidden">
        {unnamed ? (
          <span className="shrink-0 @max-sm:hidden @max-sm/titlebar:hidden">{noun}</span>
        ) : (
          <span className="max-w-full min-w-0 truncate">{name}</span>
        )}
        {mark.state !== undefined && <span className="shrink-0">{mark.state}</span>}
      </span>
    </Hint>
  );
}

function SentChip({ thread, className }: { thread: Thread; className?: string | undefined }) {
  const sent = thread.sentTo;
  if (sent === undefined) return null;
  const mark = sentMark(sent);
  const [where] = mark.hint.split("\n");
  return (
    <Hint
      label={mark.hint}
      side="bottom"
      render={
        <span
          data-testid="pane-sent"
          data-machine-state={mark.state ?? "online"}
          role="img"
          aria-label={mark.state === undefined ? where : `${where}, ${mark.state}`}
          className={cn(
            "flex min-w-0 shrink items-center gap-1 text-meta whitespace-nowrap",
            mark.state === undefined ? "text-muted-foreground" : "text-foreground",
            className,
          )}
        />
      }
    >
      <MarkGlyph mark={mark} className="size-icon-chip shrink-0" />
      <span className="min-w-0 truncate">{where?.replace(/^Runs on /, "")}</span>
      {mark.state !== undefined && <span className="shrink-0">{mark.state}</span>}
    </Hint>
  );
}
