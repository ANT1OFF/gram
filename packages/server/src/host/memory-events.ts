import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Rpc } from "../platform/unstable.ts";

const HostMemorySample = Schema.Struct({
  counterId: Schema.String.check(Schema.isMaxLength(80)),
  oomKills: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type HostMemorySample = typeof HostMemorySample.Type;

/** The host-only counter query, composed into the host protocol on the server. */
export const HostMemoryEventsRpc = Rpc.make("host.memoryEvents", {
  success: Schema.Struct({ sample: Schema.optionalKey(HostMemorySample) }),
});

/** A timed-out or failed host query leaves the current sample unavailable. */
export const boundedMemorySample = <E>(
  query: Effect.Effect<{ readonly sample?: HostMemorySample | undefined }, E>,
): Effect.Effect<HostMemorySample | undefined> =>
  query.pipe(
    Effect.map((reply) => reply.sample),
    Effect.timeoutOption("1 second"),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

/** Read the cgroup of this process. Paths from the kernel are relative to its cgroup namespace. */
export const readMemoryEvents = async (
  membership = "/proc/self/cgroup",
  root = "/sys/fs/cgroup",
): Promise<HostMemorySample | undefined> => {
  try {
    const path = /^0::(\/[^\r\n]*)$/m.exec(await readFile(membership, "utf8"))?.[1];
    if (path === undefined || path.split("/").some((part) => part === "." || part === ".."))
      return undefined;
    const file = await open(join(root, path, "memory.events"));
    try {
      const identity = await file.stat({ bigint: true });
      const counter = /^oom_kill (\d+)$/m.exec(await file.readFile("utf8"))?.[1];
      if (counter === undefined) return undefined;
      const oomKills = Number(counter);
      if (!Number.isSafeInteger(oomKills)) return undefined;
      return { counterId: `${identity.dev}:${identity.ino}`, oomKills };
    } finally {
      await file.close();
    }
  } catch (_counterUnavailable) {
    return undefined;
  }
};

export const hostMemoryEvents = Effect.promise(async () => {
  const sample = process.platform === "linux" ? await readMemoryEvents() : undefined;
  return sample === undefined ? {} : { sample };
});
