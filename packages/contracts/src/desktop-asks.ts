import { embeddingOn, type ExperimentalSettings } from "./settings.ts";

/** Where this machine's asks go now (`AsksOp` `target`): a server and one of the person's workspaces. */
export interface AsksTarget {
  readonly origin: string;
  /** What the server calls itself, as the app shows it. */
  readonly server: string;
  readonly workspaceId: string;
  readonly workspace: string;
}

/**
 * What the server asks the desktop app about its asks (`desktop-asks-port.ts`): where they go now,
 * or to send one batch of ask events there with the person's sign-in.
 */
export type AsksOp =
  | { readonly op: "target" }
  | {
      readonly op: "send";
      readonly origin: string;
      readonly workspaceId: string;
      readonly batch: unknown;
    };

export type AsksRequestMessage = { readonly type: "asks.request"; readonly id: string } & AsksOp;

export type AsksResult =
  | { readonly ok: true; readonly target: AsksTarget | null }
  | { readonly ok: true; readonly ack: number }
  | { readonly ok: false; readonly why: string };

export interface AsksResponseMessage {
  readonly type: "asks.response";
  readonly id: string;
  readonly result: AsksResult;
}

/**
 * Whether this app sends what waits on the person to a hosted server it is signed in to
 * (`experimental.hostedAsks`): with the hosted features on, on unless turned off.
 */
export const hostedAsksOn = (settings: {
  readonly experimental?: ExperimentalSettings | undefined;
}): boolean => embeddingOn(settings) && settings.experimental?.hostedAsks !== false;
