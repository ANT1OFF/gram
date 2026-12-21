import type { ThreadId } from "@gram/contracts";
import { createContext, useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { useMountEffect } from "@/lib/effects";
import { lazyPart, type LazyPart } from "@/lib/lazy-part";
import type { ThreadView } from "@/thread/thread-view";

const chatScreen = lazyPart(() => import("@/thread/thread-view"));

/** Where the chat screen's code comes from: `thread-view.tsx`, apart from the first page's. */
export const ChatScreenSource =
  createContext<LazyPart<{ readonly ThreadView: typeof ThreadView }>>(chatScreen);

/** Fetches the chat screen's code ahead of the first chat; a failure is left for that chat. */
export const preloadChatScreen = (): void => {
  chatScreen.preload().catch(() => {});
};

/**
 * A thread in a page of the embedding app's, drawn at once when the chat screen's code is here.
 * While it loads nothing shows; if it fails to load, only this place says so and offers to try
 * again, and the rest of the page carries on.
 */
export function ChatScreen({
  threadId,
  placeholder,
}: {
  threadId: ThreadId;
  placeholder?: string | undefined;
}) {
  const source = useContext(ChatScreenSource);
  const [loaded, setLoaded] = useState(source.current);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    source.preload().then(setLoaded, () => setFailed(true));
  };
  useMountEffect(() => {
    if (loaded === undefined) load();
  });
  if (loaded !== undefined)
    return (
      <loaded.ThreadView
        threadId={threadId}
        focused
        beside={{ header: null, ...(placeholder === undefined ? {} : { placeholder }) }}
      />
    );
  if (!failed) return null;
  return (
    <div
      role="status"
      data-testid="chat-screen-unloaded"
      className="flex flex-col items-center gap-2 p-6 text-center text-reading text-muted-foreground"
    >
      <p>Gram couldn&apos;t load this chat.</p>
      <Button size="sm" variant="outline" onClick={load}>
        Try again
      </Button>
    </div>
  );
}
