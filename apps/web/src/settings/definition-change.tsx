import type { SharedMcpServer } from "@gram/contracts";
import type { ReactNode } from "react";

import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";

import { definitionLines, spelledKey } from "./shared-servers-model";
import { SpelledText } from "./spelled-text";

/** What saving `next` in place of `current` writes, every part as it will be stored. */
export function DefinitionChange({
  current,
  next,
}: {
  current: SharedMcpServer;
  next: SharedMcpServer;
}) {
  return (
    <ul aria-label="What Gram saves" className="flex flex-col gap-0.5 font-mono break-words">
      {definitionLines(next, current).map((line) => (
        <li key={spelledKey(line.now)} className="flex flex-col">
          <span className="text-foreground">
            <SpelledText pieces={line.now} />
          </span>
          {line.was !== undefined && (
            <span className="text-muted-foreground">
              Was: <SpelledText pieces={line.was} />
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * A change to a confirmed server's definition, shown before it is saved: what it means, what Gram
 * will store for it, and how to undo it; saved only once confirmed, exactly as shown.
 */
export function ChangeStrip({
  label,
  message,
  current,
  next,
  confirm,
  busy,
  error,
  onConfirm,
  onKeep,
}: {
  label: string;
  message: ReactNode;
  current: SharedMcpServer;
  next: SharedMcpServer;
  confirm: string;
  busy: boolean;
  error: Error | null;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid="shared-change-strip"
      className="flex flex-col gap-2 rounded-md border border-border p-2 text-meta"
    >
      <p>{message}</p>
      <DefinitionChange current={current} next={next} />
      {error !== null && (
        <p role="alert" className="text-destructive">
          {errorMessage(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" pending={busy} pendingLabel="Saving…" onClick={onConfirm}>
          {confirm}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onKeep}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
