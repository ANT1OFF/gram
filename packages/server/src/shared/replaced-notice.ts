import type { HostId, ThreadId, WorkspaceId } from "@gram/contracts";
import type { SharedNotice } from "./limit-notices.ts";
import type { SharedRound } from "./sync.ts";

const NAMED_MOST = 10;

type Replaced = ReadonlyArray<{ readonly path: string; readonly replaced: string }>;

const named = (replaced: Replaced): string => {
  const more = replaced.length - NAMED_MOST;
  const names = replaced.slice(0, NAMED_MOST).map(({ path }) => `<shared>/${path}`);
  return `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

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
  replaced: Replaced,
): ReadonlyArray<SharedNotice> => {
  if (replaced.length === 0) return [];
  const files = named(replaced);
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

/**
 * Of the files a machine's later write won (`SharedRound.wonOver`), those written since a session
 * there opened on the earlier copy `held`, over a version that copy was not.
 */
export const replacedNewer = (
  wonOver: SharedRound["wonOver"],
  held: ReadonlyMap<string, string> | undefined,
): Replaced =>
  held === undefined
    ? []
    : wonOver.filter(
        ({ path, sent, replaced }) => held.get(path) !== sent && held.get(path) !== replaced,
      );

/**
 * What they are told when a session that opened on its machine's earlier copy (`folderForSession`)
 * wrote to a file that had been changed since that copy: the write went up over a newer version,
 * which its writer had not seen.
 */
export const newerReplacedNotices = (
  workspaceId: WorkspaceId,
  hostId: HostId,
  writer: ThreadId | undefined,
  replaced: Replaced,
): ReadonlyArray<SharedNotice> => {
  if (replaced.length === 0) return [];
  const files = named(replaced);
  const one = replaced.length === 1;
  return [
    {
      workspaceId,
      hostId,
      kind: "replaced",
      level: "news",
      title: "Shared folder: a write replaced a newer version its machine didn't have yet",
      text: `On ${hostId}${writer === undefined ? "" : `, thread ${writer}`} wrote to ${files} while that machine still held an earlier copy of the folder, so the write replaced ${one ? "a newer version" : "newer versions"} on every machine. \`shared_restore\` brings what was replaced back.`,
      ...(writer === undefined
        ? {}
        : {
            threadId: writer,
            toThread: `Your write to ${files} replaced ${one ? "a newer version" : "newer versions"} on every machine: when you started, this machine still held an earlier copy of the shared folder, so you hadn't seen what others had changed there. Read the version before yours (\`shared_history\`, \`shared_restore\`) and put back what is missing.`,
          }),
    },
  ];
};
