import type { GateFolder } from "./gate.ts";

/** A folder's permission from beforehand, while one request runs under it. */
export interface Allowance {
  /** Aborts once the permission ends, which stops what runs under it. */
  readonly ended: AbortSignal;
  /** The request is over. */
  readonly release: () => void;
}

/**
 * What the person allowed beforehand, for when they are away, as the app that embeds this keeps
 * it. Nothing a server says makes one, widens it or lengthens it.
 */
export interface AllowedBeforehand {
  /** Whether anything in the workspace has one: it then stays connected while they are away. */
  readonly any: (workspace: string) => boolean;
  /**
   * Asked for each request, with the thread that makes it by the server's word. `undefined` allows
   * nothing, and so does a failure.
   */
  readonly allow: (
    workspace: string,
    folder: Pick<GateFolder, "path"> & { readonly id: string },
    thread: { readonly id: string },
  ) => Promise<Allowance | undefined>;
}
