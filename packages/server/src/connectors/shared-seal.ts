import { canonicalSharedList, type SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { createHash } from "node:crypto";
import {
  makeBridgeVault,
  makeMemoryVault,
  type KeyVault,
  type VaultPort,
} from "../gateway/key-vault.ts";

/** Where the digest of the list the person last confirmed is kept in Gram's key vault. */
export const SHARED_SEAL_REF = "shared-mcp:confirmed";

const digestOf = (servers: ReadonlyArray<SharedMcpServer>) =>
  createHash("sha256").update(canonicalSharedList(servers)).digest("hex");

/**
 * Whether the shared list in the settings store is the one the person last confirmed from this
 * computer's app. The settings store is a file any program running as the person can write; the
 * key vault is not (the desktop app's safeStorage). So the confirmed list's digest is kept in the
 * vault, and a list that doesn't match it, written past Gram or by a Gram that lost its vault, is
 * given to no agent until the person confirms it again.
 */
export interface SharedSeal {
  /** Records `servers` as confirmed; an empty list needs no record. */
  readonly confirm: (servers: ReadonlyArray<SharedMcpServer>) => Effect.Effect<void>;
  /** Whether `servers` is the list last confirmed. An empty list always is. */
  readonly confirmed: (servers: ReadonlyArray<SharedMcpServer>) => Effect.Effect<boolean>;
}

/** A seal over `vault`; the confirmed digest is read once and then kept, as only `confirm` changes it. */
export const makeSharedSeal = (vault: KeyVault): SharedSeal => {
  let known: string | null | undefined;
  const read = Effect.suspend(() =>
    known !== undefined
      ? Effect.succeed(known)
      : vault.get(SHARED_SEAL_REF).pipe(
          Effect.map((value) => Option.getOrNull(Option.map(value, Redacted.value))),
          Effect.tap((value) =>
            Effect.sync(() => {
              known = value;
            }),
          ),
          Effect.orElseSucceed(() => null),
        ),
  );
  return {
    confirm: (servers) =>
      Effect.gen(function* () {
        const digest = servers.length === 0 ? null : digestOf(servers);
        yield* (
          digest === null
            ? vault.remove(SHARED_SEAL_REF)
            : vault.set(SHARED_SEAL_REF, Redacted.make(digest))
        ).pipe(Effect.ignore);
        known = digest;
      }),
    confirmed: (servers) =>
      servers.length === 0
        ? Effect.succeed(true)
        : Effect.map(read, (digest) => digest !== null && digest === digestOf(servers)),
  };
};

let shared: SharedSeal | undefined;

/**
 * This process's seal: over the desktop app's vault when the server runs under it, else over
 * memory, so a server without one asks for the list to be confirmed after each start.
 */
export const sharedSeal = (): SharedSeal => {
  if (shared === undefined) {
    const port = (process as { parentPort?: VaultPort }).parentPort;
    shared = makeSharedSeal(port === undefined ? makeMemoryVault() : makeBridgeVault(port));
  }
  return shared;
};
