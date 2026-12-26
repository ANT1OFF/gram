import type { ThreadId } from "@gram/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useRef } from "react";

import { useApi } from "@/api/context";
import { useEmbedShell } from "@/embed/store";
import { listen, useSubscription } from "@/lib/effects";
import { Shimmer } from "@/motion";
import { PanelMessage } from "@/panels/panel-message";

import { filesProblem } from "./files-problem";
import { PAGE_LINK_MESSAGE, pageDocument } from "./page-document";

const messageIn = (data: unknown): { readonly type?: unknown; readonly href?: unknown } =>
  typeof data === "object" && data !== null ? data : {};

/**
 * An HTML file of the thread's as a page, in the frame the embedding app gave for it
 * (`MountOptions.pageFrame`), nothing where it gave none: a sandbox with no origin and no network,
 * which reaches neither the app nor the person's sign-in. `reads` reads the file again; `at` is where
 * it opens (`?theme=dark#board`). A link is handed to `onLink` only just after a click or a key in the page.
 */
export function PageFrame({
  threadId,
  path,
  at = "",
  reads = 0,
  onLink,
}: {
  threadId: ThreadId;
  path: string;
  at?: string | undefined;
  reads?: number | string | undefined;
  onLink?: ((href: string) => void) | undefined;
}) {
  const api = useApi();
  const address = useEmbedShell((s) => s.pageFrame);
  const frame = useRef<HTMLIFrameElement>(null);
  const query = useQuery({
    queryKey: ["page-document", threadId, path, reads],
    queryFn: async () => ({ html: await pageDocument(api, threadId, path), readAt: Date.now() }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    placeholderData: keepPreviousData,
  });
  const html = query.data?.html;
  useSubscription(
    () =>
      listen(window, "message", (event) => {
        const page = frame.current?.contentWindow;
        if (page === undefined || page === null || event.source !== page) return;
        const { type, href } = messageIn(event.data);
        if (type === "gram-page-ready") page.postMessage({ type: "gram-page", html }, "*");
        if (type !== PAGE_LINK_MESSAGE || typeof href !== "string") return;
        const clicked =
          navigator.userActivation.isActive && document.activeElement === frame.current;
        if (clicked) onLink?.(href);
      }),
    [html, onLink],
  );

  if (address === undefined) return null;
  if (query.status === "pending") {
    return (
      <PanelMessage>
        <Shimmer>Loading…</Shimmer>
      </PanelMessage>
    );
  }
  if (query.status === "error") return <PanelMessage>{filesProblem(query.error)}</PanelMessage>;
  return (
    <iframe
      ref={frame}
      key={query.data.readAt}
      data-testid="page-frame"
      title={path.slice(path.lastIndexOf("/") + 1)}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      src={`${address}${at}`}
      className="block size-full min-h-0 flex-1 border-0 bg-[Canvas] scheme-light"
    />
  );
}
