import type { HostId, Thread } from "@gram/contracts";
import { effectiveCheckout } from "@gram/contracts";

import { Hint } from "@/components/hint";
import { useEmbedShell, useMachineNoun } from "@/embed/store";
import { cn } from "@/lib/utils";
import { tildify } from "@/new-thread/path";
import { useHome } from "@/new-thread/use-folder";

import { AwaitingMachineChip } from "./awaiting-machine";
import { sentMark, threadHost } from "./machine-mark";
import { MarkGlyph, useMachineMark } from "./machine-marker";

/**
 * Where a thread on another machine runs, in the pane header: the machine's name, and that it is
 * offline when it is (a hosted machine nobody named goes unnamed, and unsaid while it is online), then its folder there (`~` for its home), with the whole path and the
 * machine's state on hover. Nothing for a thread on this machine; for one started before its
 * machine, that the machine is starting or that none came (`AwaitingMachineChip`).
 *
 * Two chips rather than one: short of room the header drops whole chips, and the folder is the one
 * to go, so the machine and its state stay as long as any chip does.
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
  const reachable =
    mark?.name !== undefined && (mark.state === undefined || mark.state === "restoring");
  const home = useHome(reachable ? hostId : undefined);
  const noun = useMachineNoun();
  if (mark === undefined) return null;
  const unnamed = mark.machineId !== undefined;
  const name = mark.name ?? "another machine";
  const folder = reachable ? tildify(path, home) : path;
  const where = `Runs on ${name} in ${path}`;
  const [, ...state] = mark.hint.split("\n");
  const label = [where, ...state].join("\n");
  const { hosted: _namedBesideItInstead, ...plain } = mark;
  return (
    <>
      {(!unnamed || mark.state !== undefined) && (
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
      )}
      <Hint
        label={label}
        side="bottom"
        render={
          <span
            data-testid="pane-machine-folder"
            aria-hidden
            className={cn(
              "max-w-48 min-w-0 shrink-0 truncate font-mono text-meta text-muted-foreground",
              className,
            )}
          />
        }
      >
        {folder}
      </Hint>
    </>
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
