import type { ReactElement, ReactNode } from "react";

import type { ShellSentMessage } from "@/embed/contract";
import { useEmbedShell } from "@/embed/store";

/** What the embedding app says about a sent message, if it says anything. An app that throws says nothing. */
export function useHostMessage(text: string | undefined): ShellSentMessage | undefined {
  const read = useEmbedShell((s) => s.sentMessages?.read);
  if (read === undefined || text === undefined) return undefined;
  try {
    return read(text);
  } catch (error) {
    console.error("The embedding app could not read a sent message.", error);
    return undefined;
  }
}

/** Where a message came from, over its bubble. */
export function HostMessageLabel({ children }: { children: string }): ReactElement {
  return (
    <span data-testid="host-message-label" className="ml-auto text-meta text-muted-foreground">
      {children}
    </span>
  );
}

/** A message the embedding app sent itself: one quiet line, which opens to what it said. */
export function FoldedHostMessage({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  return (
    <details data-testid="host-message-folded" className="text-meta text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm hover:text-foreground">{label}</summary>
      <div className="mt-1 whitespace-pre-wrap wrap-anywhere">{children}</div>
    </details>
  );
}
