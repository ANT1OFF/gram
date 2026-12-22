import { lstatSync } from "node:fs";
import { join } from "node:path";
import { fieldsOf } from "@gram/contracts";
import * as Predicate from "effect/Predicate";
import { privateJsonFile } from "../http/remote-sessions.ts";
import { type DialNonce, type DialNonceStore, NO_DIALS, NONCES_KEPT } from "./paired-machines.ts";

const HOST_DIAL_NONCE = /^[a-f0-9]{32}$/;

const isNonceOf =
  (shape: RegExp) =>
  (value: unknown): value is DialNonce =>
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    shape.test(value[0]) &&
    Number.isSafeInteger(value[1]);

const DIAL_NONCES_FILE = "dial-nonces.json";

const dialNoncesPath = (dataDir: string, name: string = DIAL_NONCES_FILE) =>
  join(dataDir, "remote-access", name);

/** The `seen` the nonces file's modified time holds, whether or not its content can be read. */
export const dialNoncesLastSeen = (
  dataDir: string,
  name: string = DIAL_NONCES_FILE,
): number | undefined => {
  try {
    return Math.ceil(lstatSync(dialNoncesPath(dataDir, name)).mtimeMs) + 1000;
  } catch {
    return undefined;
  }
};

/**
 * The accepted dials' nonces in `<dataDir>/remote-access/dial-nonces.json`, as the machines are.
 * Another kind of dial keeps its own under `name`, with nonces of its own `shape`.
 */
export const fileNonceStore = (
  dataDir: string,
  name: string = DIAL_NONCES_FILE,
  shape: RegExp = HOST_DIAL_NONCE,
): DialNonceStore => {
  const file = privateJsonFile(dataDir, name, 256 * 1024);
  const isNonce = isNonceOf(shape);
  return {
    read: () => {
      const value = file.read();
      if (value === undefined) return NO_DIALS;
      const record = fieldsOf(value);
      const nonces = record.get("nonces");
      const floor = record.get("floor");
      const seen = record.get("seen");
      if (
        !Predicate.isObject(value) ||
        record.get("version") !== 1 ||
        typeof floor !== "number" ||
        !Number.isSafeInteger(floor) ||
        typeof seen !== "number" ||
        !Number.isSafeInteger(seen) ||
        !Array.isArray(nonces) ||
        nonces.length > NONCES_KEPT ||
        !nonces.every(isNonce)
      )
        throw new Error("Dial nonce storage is invalid");
      return { nonces, floor, seen };
    },
    write: ({ nonces, floor, seen }) => file.write({ version: 1, floor, seen, nonces }, seen),
    lastSeen: () => dialNoncesLastSeen(dataDir, name),
  };
};
