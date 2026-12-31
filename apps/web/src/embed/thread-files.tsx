import { ThreadId, type ThreadId as Id } from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { useLayoutSync, useSubscription } from "@/lib/effects";
import { LinkQuestion } from "@/links/link-dialog";
import { FilesAloneProvider } from "@/panels/files/alone";
import { FilesPanel } from "@/panels/files/files-panel";
import { filesProblem } from "@/panels/files/files-problem";
import { openInTree, showInTree, useFilesStore } from "@/panels/files/files-store";
import { useFoldedRoots } from "@/panels/files/folded-roots";
import { PanelMessage } from "@/panels/panel-message";

import type { ThreadFilesProps } from "./contract";
import { openCandidates, openedPath } from "./opened-path";
import { useEmbedShell } from "./store";
import { ThreadConnection } from "./thread-connection";

const forgetWhatWasTyped = () => {
  if (useEmbedShell.getState().mounted) return;
  const { setFilter, setMode, setSearch } = useFilesStore.getState();
  setFilter("");
  setMode("names");
  setSearch({ query: "" });
};

/**
 * The files of a thread's checkouts on a page that hasn't mounted the app, on its own connection.
 * The open files stay open for the next time the page shows them. It reads the thread itself and
 * leaves the app's list of threads alone, so it can stand on a page beside the app too.
 */
export function ThreadFiles({ threadId, server, ...props }: ThreadFilesProps) {
  return (
    <ThreadConnection
      threadId={threadId}
      server={server}
      opening="Opening the files…"
      onClose={forgetWhatWasTyped}
    >
      <Checkouts threadId={ThreadId.make(threadId)} {...props} />
    </ThreadConnection>
  );
}

function Checkouts({
  threadId,
  open,
  onMention,
  onShown,
  onAgain,
}: Omit<ThreadFilesProps, "threadId" | "server"> & { threadId: Id }) {
  const api = useApi();
  const appAsks = useEmbedShell((s) => s.mounted);
  const read = useQuery({
    queryKey: ["thread.summary", threadId],
    queryFn: () => api.threadSummary(threadId),
    retry: false,
  });
  useReadAgainOnceConnected();
  const thread = read.data?.thread;
  const opened = useRef<string>(undefined);
  const { id: openId, path: openPath } = open ?? {};
  useSubscription(() => {
    if (openId === undefined || openPath === undefined) return;
    if (thread === undefined || opened.current === openId) return;
    let shown = true;
    void openedPath(api, thread, openPath).then((at) => {
      if (!shown) return;
      opened.current = openId;
      if (at === undefined) return;
      const { filter, setFilter, setMode, openAt } = useFilesStore.getState();
      if (at.folder || !at.path.toLowerCase().includes(filter.trim().toLowerCase())) setFilter("");
      setMode("names");
      useFoldedRoots.getState().unfold(threadId, at.root);
      (at.folder ? openInTree : showInTree)(threadId, at.root, at.path);
      if (at.line !== undefined) openAt(threadId, at.path, at.line);
    });
    return () => {
      shown = false;
    };
  }, [api, thread, threadId, openId, openPath]);
  const alone = useMemo(
    () => (thread === undefined ? undefined : { thread, onMention, onAgain }),
    [thread, onMention, onAgain],
  );
  const panel = useRef<HTMLDivElement>(null);
  const told = useRef(false);
  useLayoutSync(() => {
    if (thread === undefined || told.current) return;
    told.current = true;
    const { filter = "", focused = false, folders = [] } = onShown?.() ?? {};
    if (filter !== "") useFilesStore.getState().setFilter(filter);
    for (const folder of folders) {
      const [at] = openCandidates(thread, `${folder}/`);
      if (at) openInTree(threadId, at.root, at.path);
    }
    if (focused) panel.current?.querySelector("input")?.focus();
  }, [thread, threadId, onShown]);
  if (alone === undefined)
    return read.status === "error" ? (
      <div className="flex flex-col items-center">
        <PanelMessage>{filesProblem(read.error)}</PanelMessage>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={read.isFetching}
          onClick={onAgain ?? (() => void read.refetch())}
        >
          Try again
        </Button>
      </div>
    ) : (
      <PanelMessage loading>Opening the files…</PanelMessage>
    );
  return (
    <FilesAloneProvider value={alone}>
      <div ref={panel} className="contents">
        <FilesPanel threadId={threadId} />
      </div>
      {!appAsks && <LinkQuestion />}
    </FilesAloneProvider>
  );
}

const useReadAgainOnceConnected = () => {
  const api = useApi();
  const queries = useQueryClient();
  useSubscription(() => {
    let lost = false;
    return api.connection.subscribe(() => {
      const { status } = api.connection.get();
      if (status === "reconnecting") lost = true;
      else if (status === "open" && lost) {
        lost = false;
        void queries.invalidateQueries();
      }
    });
  }, [api, queries]);
};
