import type { ThreadId } from "@gram/contracts";
import { Copy, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { forgetOutgoing } from "@/composer/outbox";
import { outgoingTo, useOutgoingStore } from "@/stores/outgoing";

import { copyMarkdown } from "./copy-command";
import { wordsOf } from "./outgoing-line";

/**
 * What a person wrote to a thread that closed before it was sent, where the thread was: to read
 * and copy, until they let it go. Should the thread be opened again, it stands in its conversation.
 */
export function UnsentWords({ threadId }: { threadId: ThreadId }) {
  const everything = useOutgoingStore((s) => s.all);
  const left = outgoingTo(everything, threadId).filter(
    ({ state }) => state !== "taken" && state !== "returned",
  );
  if (left.length === 0) return null;
  return (
    <section
      aria-label="What you wrote here that wasn't sent"
      data-testid="unsent-words"
      className="flex max-h-[50%] w-full thread-column shrink-0 flex-col gap-3 overflow-y-auto px-6 py-4 text-reading"
    >
      {left.map((entry) => (
        <Message key={entry.id} from="user" className="items-end gap-1">
          <MessageContent className="wrap-anywhere whitespace-pre-wrap">
            {entry.input.text}
            {(entry.input.attachments ?? []).map(({ path, name }) => (
              <span key={path} className="block text-meta text-muted-foreground">
                {name ?? path.split(/[\\/]/).at(-1)}
              </span>
            ))}
          </MessageContent>
          <p role="status" className="flex items-center gap-1 text-meta text-destructive">
            <TriangleAlert aria-hidden className="size-icon-chip shrink-0" />
            {wordsOf(entry, false)}
          </p>
          <div className="flex items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              onClick={() => void copyMarkdown(entry.input.text, { toast: true })}
            >
              <Copy aria-hidden />
              Copy
            </Button>
            <Button size="xs" variant="ghost" onClick={() => forgetOutgoing(entry.id)}>
              Discard
            </Button>
          </div>
        </Message>
      ))}
    </section>
  );
}
