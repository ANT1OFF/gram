import { SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  makeBridgeVault,
  makeMemoryVault,
  type KeyVault,
  type VaultError,
  type VaultPort,
} from "../gateway/key-vault.ts";

/** Where the servers the person confirmed are kept in Gram's key vault. */
export const SHARED_SEAL_REF = "shared-mcp:confirmed";

const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(SharedMcpServer)));

/**
 * The shared servers the person confirmed from this computer's app, kept in Gram's key vault
 * rather than beside the list in the settings store, which any program running as the person can
 * write. A stored server reaches an agent only as the person confirmed it
 * (`confirmedSharedServers`); what isn't is shown to them to confirm. On macOS the vault is the
 * Keychain-held safeStorage key, which another program can't read unprompted. On Windows and on
 * Linux with an unlocked keyring, a program running as the person can forge the vault's entries,
 * so there this guards against an agent editing the settings store, not against one that sets out
 * to break Gram's own encryption.
 */
export interface SharedSeal {
  /** The confirmed servers; none when nothing is confirmed. Fails when the vault can't be read. */
  readonly confirmed: Effect.Effect<ReadonlyArray<SharedMcpServer>, VaultError>;
  /** Keeps `servers` as the confirmed ones; fails, keeping nothing, when the vault can't. */
  readonly keep: (servers: ReadonlyArray<SharedMcpServer>) => Effect.Effect<void, VaultError>;
}

/** A seal over `vault`; what it holds is read once and then kept, as only `keep` changes it. */
export const makeSharedSeal = (vault: KeyVault): SharedSeal => {
  let known: ReadonlyArray<SharedMcpServer> | undefined;
  return {
    confirmed: Effect.suspend(() =>
      known !== undefined
        ? Effect.succeed(known)
        : vault.get(SHARED_SEAL_REF).pipe(
            Effect.map((value) =>
              Option.match(value, {
                onNone: () => [],
                onSome: (text) => Option.getOrElse(decodeList(Redacted.value(text)), () => []),
              }),
            ),
            Effect.tap((list) =>
              Effect.sync(() => {
                known = list;
              }),
            ),
          ),
    ),
    keep: (servers) =>
      (servers.length === 0
        ? vault.remove(SHARED_SEAL_REF)
        : vault.set(SHARED_SEAL_REF, Redacted.make(JSON.stringify(servers)))
      ).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            known = servers;
          }),
        ),
      ),
  };
};

let shared: SharedSeal | undefined;

/**
 * This process's seal: over the desktop app's vault when the server runs under it, else over
 * memory, so a server without one asks for its servers to be confirmed after each start.
 */
export const sharedSeal = (): SharedSeal => {
  if (shared === undefined) {
    const port = (process as { parentPort?: VaultPort }).parentPort;
    shared = makeSharedSeal(port === undefined ? makeMemoryVault() : makeBridgeVault(port));
  }
  return shared;
};

/** Starts this process's seal afresh, as a new server would: each test is one. */
export const forgetSharedSeal = (): void => {
  shared = undefined;
};
