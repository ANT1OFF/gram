import { createHash } from "node:crypto";

export const WIP_REF_PREFIX = "refs/gram/wip";

/**
 * The host's own name under `refs/gram/wip`, when it has one: `GRAM_HOST_WIP_NAMESPACE`. A host
 * whose remote lets each machine write only refs under its own name (a hosted sandbox behind a
 * git proxy, say) keeps its threads' work at `refs/gram/wip/<namespace>/<thread>`, and reads it
 * back from there. Unset, or not a plain name, the ref is `refs/gram/wip/<thread>`.
 */
export const WIP_NAMESPACE_ENV = "GRAM_HOST_WIP_NAMESPACE";
const NAMESPACE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/;
const hostNamespace = (): string | undefined => {
  const value = process.env[WIP_NAMESPACE_ENV];
  return value !== undefined && NAMESPACE.test(value) ? value : undefined;
};

const FOLDER_KEY = /--[0-9a-f]{16}$/;
const folderKey = (folder: string) =>
  createHash("sha256").update(folder).digest("hex").slice(0, 16);

/**
 * Where this host keeps the thread's work of `folder`, its path as Gram names it:
 * `refs/gram/wip/<thread>--<folder>`, under the host's namespace when it has one. Without
 * `folder`, the thread's one ref from before each folder had its own: `refs/gram/wip/<thread>`.
 */
export const wipRef = (threadId: string, folder?: string): string => {
  const namespace = hostNamespace();
  const name = folder === undefined ? threadId : `${threadId}--${folderKey(folder)}`;
  return namespace === undefined
    ? `${WIP_REF_PREFIX}/${name}`
    : `${WIP_REF_PREFIX}/${namespace}/${name}`;
};

export const withoutFolder = (ref: string) => ref.replace(FOLDER_KEY, "");

/**
 * Whether `ref` is where a host keeps `threadId`'s work, of one folder or the thread's one ref from
 * before: with no namespace, or under one.
 */
export const isWipRefOf = (ref: string, threadId: string): boolean => {
  const bare = withoutFolder(ref);
  if (bare === `${WIP_REF_PREFIX}/${threadId}`) return true;
  const start = `${WIP_REF_PREFIX}/`;
  const end = `/${threadId}`;
  if (!bare.startsWith(start) || !bare.endsWith(end)) return false;
  return NAMESPACE.test(bare.slice(start.length, bare.length - end.length));
};

export const isOwnWipRef = (ref: string, threadId: string) =>
  ref === wipRef(threadId) || (FOLDER_KEY.test(ref) && withoutFolder(ref) === wipRef(threadId));

export const leaseRef = (ref: string) =>
  `refs/gram/wip-lease/${ref.slice(WIP_REF_PREFIX.length + 1)}`;
export const fetchedRef = (ref: string) =>
  `refs/gram/wip-fetched/${ref.slice(WIP_REF_PREFIX.length + 1)}`;
