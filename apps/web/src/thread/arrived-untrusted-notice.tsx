import { arrivedUntrusted, type ThreadId } from "@gram/contracts";
import { useMutation } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { useThreadsStore } from "@/stores/threads";

import { useThreadDialogs } from "./thread-dialogs-store";

/**
 * Above the composer while a folder a move brought to this computer is untrusted: its sessions
 * open without the folder's own hooks, allow rules and MCP servers until the user trusts it here,
 * which applies from its next session.
 */
export function ArrivedUntrustedNotice({ threadId }: { threadId: ThreadId }) {
  const api = useApi();
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const trust = useMutation({
    mutationFn: () => api.trustFolder(threadId),
    onError: (error) =>
      useThreadDialogs.getState().fail(`Couldn't trust this folder: ${errorMessage(error)}`),
  });
  if (thread === undefined || !arrivedUntrusted(thread)) return null;
  return (
    <aside
      aria-label="Folder untrusted"
      data-testid="arrived-untrusted-notice"
      className="flex w-full thread-column shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-6 py-2 text-reading"
    >
      <ShieldAlert aria-hidden className="size-icon-row shrink-0 text-warning-text" />
      <p className="min-w-0 flex-1">
        This folder came from {thread.relocated?.from} and is untrusted until you trust it.{" "}
        <span className="text-muted-foreground">
          Its sessions open without the folder's own hooks, allow rules and MCP servers.
        </span>
      </p>
      <Button size="sm" variant="outline" disabled={trust.isPending} onClick={() => trust.mutate()}>
        Trust this folder
      </Button>
    </aside>
  );
}
