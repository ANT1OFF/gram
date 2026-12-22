import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "@/lib/utils";
import { Expand } from "@/motion";

import { DigestLine } from "./digest-line";
import { StreamLineView } from "./feature-card";
import { updateWords, type StreamDigest, type TimedLine } from "./stream-model";

const COUNT_TONE: Record<string, string> = {
  ask: "text-status-needs",
  failed: "text-destructive",
};

/**
 * The background events a run of digests brought, as one update in the orchestrator's stream: a
 * single line of muted meta (`text-meta`, `fg-muted`, regular weight), "09:19 Update · 2 merged ·
 * 1 report · More", its time first, with no box, no rule and no glyph but its fold's chevron
 * (History's clock means History). It takes no padding of its own: the transcript's one 12 px step
 * between blocks sets it apart, the same above it and below, so it reads as a marker between the
 * orchestrator's answers rather than one of them. It opens in place on every line it gathered and on the digests behind
 * them, so nothing is hidden, only folded; an update with a line that needs the user or failed
 * starts open. A run that spoke no line is its digest line alone, in the same box.
 */
export function UpdateBlock({
  lines,
  digests,
}: {
  lines: readonly TimedLine[];
  digests: readonly StreamDigest[];
}) {
  const words = updateWords(lines, digests);
  const [toggled, setToggled] = useState<boolean>();
  const open = toggled ?? words.needsYou;
  const [everOpened, setOpened] = useState(false);
  const opened = everOpened || open;
  const bodyId = useId();
  const box = "w-full";
  if (lines.length === 0) {
    return digests.length === 0 ? null : (
      <div data-testid="update-block" data-lines={0} className={box}>
        <DigestLine digests={digests} />
      </div>
    );
  }
  const said = words.counts.map((count) => count.text);
  if (words.digest.count !== undefined) said.push(words.digest.count);
  return (
    <div data-testid="update-block" data-lines={lines.length} data-open={open} className={box}>
      <button
        type="button"
        data-testid="update-block-toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        aria-label={["Update", ...said, words.time].filter((word) => word !== undefined).join(", ")}
        className="group flex w-full min-w-0 items-center gap-1.5 rounded-sm py-0.5 text-left text-meta outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          setToggled(!open);
          setOpened(true);
        }}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-fast) group-hover:text-foreground",
            open && "rotate-90",
          )}
        />
        <UpdateTime time={words.time} />
        <span className="min-w-0 truncate text-muted-foreground">
          <span>Update</span>
          {words.counts.map((count) => (
            <span key={count.kind}>
              {" · "}
              <span className={COUNT_TONE[count.kind]}>{count.text}</span>
            </span>
          ))}
          {words.digest.count !== undefined && <span> · {words.digest.count}</span>}
        </span>
        <FoldWord open={open} />
      </button>
      <Expand open={open} id={bodyId}>
        {opened && (
          <div data-testid="update-block-body" className="flex flex-col pt-0.5 pb-1 pl-5">
            {lines.map(({ line, at }, index) => (
              <StreamLineView key={`${line.key}:${index}`} line={line} at={at} />
            ))}
            {digests.length > 0 && <DigestLine digests={digests} />}
          </div>
        )}
      </Expand>
    </div>
  );
}

function UpdateTime({ time }: { time: string | undefined }) {
  if (time === undefined) return null;
  return (
    <span data-testid="update-block-time" className="shrink-0 text-muted-foreground tabular-nums">
      {time}
    </span>
  );
}

function FoldWord({ open }: { open: boolean }) {
  return (
    <span
      aria-hidden
      data-testid="update-block-fold"
      className="shrink-0 text-muted-foreground group-hover:text-foreground"
    >
      {open ? "Less" : "More"}
    </span>
  );
}
