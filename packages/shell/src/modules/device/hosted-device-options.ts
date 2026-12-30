import type { AppHost } from "./app-use.ts";
import type { AllowedBeforehand } from "./beforehand.ts";
import type { LendBounds } from "./folders.ts";
import type { DeviceGateOptions } from "./gate.ts";
import type { Presence } from "./hosted-device-state.ts";
import type { Connect } from "./lending.ts";
import type { Fetch } from "./hosted.ts";

/** The operating system's keychain, through the app's key vault. */
export interface DeviceSecrets {
  /**
   * Whether secrets are kept by a real keyring, asked once the app is ready. Without one, a
   * sign-in lasts for the session and lending is unavailable.
   */
  readonly strong: () => Promise<boolean>;
  readonly get: (name: string) => Promise<string | undefined>;
  readonly set: (name: string, value: string) => Promise<void>;
  readonly remove: (name: string) => Promise<void>;
}

export interface HostedDeviceOptions {
  /** Where the lending settings and the log are kept: the app's own data folder. */
  readonly dataDir: string;
  readonly secrets: DeviceSecrets;
  readonly fetch: Fetch;
  readonly openBrowser: (url: string) => Promise<void>;
  /**
   * Asks the person, in a window the main process owns, to accept a server they haven't signed
   * in to before. Shown with the origin in its ASCII form and the server's own name as its word.
   */
  readonly confirmServer: (server: {
    readonly origin: string;
    readonly name: string;
  }) => Promise<boolean>;
  readonly ask: DeviceGateOptions["ask"];
  /** This app calls `ask`'s `asking`, and draws an ask in the place a page keeps for it. */
  readonly asksInPages?: boolean;
  readonly presence: Presence;
  /**
   * What the person allowed beforehand, for when they are away, where the app that embeds this
   * keeps such permissions. Left out, every request needs them there.
   */
  readonly beforehand?: AllowedBeforehand;
  readonly bounds: LendBounds;
  /** The environment commands get, filtered, and the values to redact from their output. */
  readonly environment: () => {
    readonly env: Readonly<Record<string, string>>;
    readonly secrets: ReadonlyArray<string>;
  };
  /** What drives the apps the person lends, and which those are. Left out, none can be lent. */
  readonly apps?: AppHost;
  readonly machineName: string;
  readonly platform: "darwin" | "linux" | "win32";
  /** The wall clock. */
  readonly now: () => number;
  /** A clock that only goes forward. */
  readonly elapsed: () => number;
  readonly connect?: Connect;
  /** Something changed that the windows show. */
  readonly changed?: () => void;
  /**
   * Aborted when the app quits, or the device is no longer wanted, while it is still being made:
   * no more servers are restored, and each sign-in restored so far settles
   * (`TokenKeeper.settle`), so a renewal its restore started keeps the refresh token it rotates.
   */
  readonly stopping?: AbortSignal;
}
