import type { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import type { SharedNotice } from "./limit-notices.ts";

const NAMED_MOST = 10;

/**
 * What the orchestrator, the person and the writing thread are told when a write on a lazy machine
 * went up over a file that machine held only as a stand-in: the write replaced, on every machine, a
 * version its writer never had, as a `>>` to a stand-in's path does. The version it replaced is
 * kept, so `shared_restore` brings it back.
 */
export const replacedNotices = (
  workspaceId: WorkspaceId,
  hostId: HostId,
  writer: ThreadId | undefined,
  replaced: ReadonlyArray<{ readonly path: string; readonly replaced: string }>,
): ReadonlyArray<SharedNotice> => {
  if (replaced.length === 0) return [];
  const named = replaced.slice(0, NAMED_MOST).map(({ path }) => `<shared>/${path}`);
  const more = replaced.length - named.length;
  const files = `${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  const one = replaced.length === 1;
  return [
    {
      workspaceId,
      hostId,
      kind: "replaced",
      level: "news",
      title: "Shared folder: a write replaced a file its machine didn't hold",
      text: `On ${hostId}${writer === undefined ? "" : `, thread ${writer}`} wrote to ${files}, which ${one ? "it" : "they"} held only as a stand-in, so the write replaced ${one ? "that file" : "those files"} on every machine. If it was an append or meant for the file's content, \`shared_restore\` brings the replaced version back.`,
      ...(writer === undefined
        ? {}
        : {
            threadId: writer,
            toThread: `Your write to ${files} replaced the whole file on every machine: ${one ? "it wasn't" : "they weren't"} on this machine, only ${one ? "its" : "their"} \`.gram-remote\` stand-in, so what you wrote is all ${one ? "it holds" : "they hold"} now. If you meant to change the file rather than replace it, \`shared_restore\` the version before, \`shared_get\` it, and write again.`,
          }),
    },
  ];
};
