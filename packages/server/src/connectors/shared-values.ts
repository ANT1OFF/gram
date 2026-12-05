import { createHash } from "node:crypto";
import type { SharedValues } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { KeyVault, VaultError } from "../gateway/key-vault.ts";

const decodeValues = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ for: Schema.String, values: Schema.Record(Schema.String, Schema.String) }),
  ),
);

/** The key vault ref the values for `address` (`sharedAddress`) are kept under. */
export const sharedValuesRef = (address: string): string =>
  `mcp-values:${createHash("sha256").update(address).digest("hex")}`;

/**
 * The values Gram keeps for shared servers, in its key vault and nowhere else, by address: a
 * value entered for one server's command and arguments is never another's. What it holds is read
 * once per address and then kept, as only `set` and `forget` change it.
 */
export interface SharedValueStore {
  /** The values kept for `address`; none when there are none. Fails when the vault can't be read. */
  readonly read: (address: string) => Effect.Effect<SharedValues | undefined, VaultError>;
  /** Keeps `name`'s value for `address`, or forgets it when `value` is `undefined`. */
  readonly set: (
    address: string,
    name: string,
    value: Redacted.Redacted<string> | undefined,
  ) => Effect.Effect<void, VaultError>;
  /** Forgets every value kept for `address` but `names`'s. */
  readonly keepOnly: (
    address: string,
    names: ReadonlySet<string>,
  ) => Effect.Effect<void, VaultError>;
}

export const makeSharedValueStore = (vault: KeyVault): SharedValueStore => {
  const known = new Map<string, SharedValues | undefined>();
  const read = (address: string) =>
    Effect.suspend(() =>
      known.has(address)
        ? Effect.succeed(known.get(address))
        : vault.get(sharedValuesRef(address)).pipe(
            Effect.map((value) =>
              Option.match(value, {
                onNone: () => undefined,
                onSome: (text) => Option.getOrUndefined(decodeValues(Redacted.value(text))),
              }),
            ),
            Effect.tap((values) => Effect.sync(() => known.set(address, values))),
          ),
    );
  const keep = (address: string, values: Readonly<Record<string, string>>) => {
    const ref = sharedValuesRef(address);
    const kept: SharedValues = { for: address, values };
    return (
      Object.keys(values).length === 0
        ? vault.remove(ref)
        : vault.set(ref, Redacted.make(JSON.stringify(kept)))
    ).pipe(
      Effect.tap(() =>
        Effect.sync(() => known.set(address, Object.keys(values).length === 0 ? undefined : kept)),
      ),
    );
  };
  return {
    read,
    set: (address, name, value) =>
      Effect.gen(function* () {
        const before = yield* read(address);
        const values = { ...(before?.for === address ? before.values : {}) };
        if (value === undefined) delete values[name];
        else values[name] = Redacted.value(value);
        yield* keep(address, values);
      }),
    keepOnly: (address, names) =>
      Effect.gen(function* () {
        const before = yield* read(address);
        if (before === undefined) return;
        const kept = Object.entries(before.values).filter(([name]) => names.has(name));
        if (kept.length === Object.keys(before.values).length) return;
        yield* keep(address, Object.fromEntries(kept));
      }),
  };
};
