import { describe, expect, it } from "@effect/vitest";
import { type AgentModel, HostId, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { pinFreshSessionModel } from "./model-slots.ts";

const MACHINE = HostId.make("m-000000000000000000000042");
const OPUS: AgentModel = {
  id: "claude-opus-5-6",
  displayName: "Opus 5.6",
  supportsEffort: true,
  efforts: ["high"],
};

const threadOn = (extra: Partial<Thread>): Thread =>
  ({
    id: "t1",
    model: { agent: "claude", model: "opus" },
    checkout: { kind: "main", path: "/srv/work/repo", hostId: MACHINE },
    ...extra,
  }) as never;

const OFFLINE = {};
const online = (models?: ReadonlyArray<AgentModel>) => ({ onlineSince: 1, models });

/** The model a hosted server opens `thread` on, while its machine is as `machine` says. */
const openedOn = (thread: Thread, machine: object) =>
  pinFreshSessionModel(
    {} as never,
    { list: () => [{ id: MACHINE, name: "worker", ...machine }] as never },
    {
      getSettings: Effect.succeed({ hosting: { enabled: true } } as never),
      updateThread: (_id, change) => Effect.succeed(change(thread)),
    },
    () => Effect.void,
    thread,
  ).pipe(Effect.map((pinned) => pinned.model.model));

describe("a hosted thread saved on a model family's name", () => {
  const resumed = threadOn({ agentSessionId: "session-1" });

  it.effect("resumes on that name while its machine is offline", () =>
    Effect.gen(function* () {
      expect(yield* openedOn(resumed, OFFLINE)).toBe("opus");
    }),
  );

  it.effect("resumes on the exact model once its machine lists one", () =>
    Effect.gen(function* () {
      expect(yield* openedOn(resumed, online([OPUS]))).toBe(OPUS.id);
    }),
  );

  it.effect("is refused while its machine is online and lists no model of the family", () =>
    Effect.gen(function* () {
      for (const machine of [online(), online([])]) {
        const refused = yield* openedOn(resumed, machine).pipe(Effect.flip);
        expect(refused._tag).toBe("AgentUnavailable");
      }
    }),
  );

  it.effect("starts its first session only on an exact model", () =>
    Effect.gen(function* () {
      const unused = threadOn({ agentSessionId: "session-1", agentSessionUnused: true });
      for (const thread of [threadOn({}), unused]) {
        const refused = yield* openedOn(thread, OFFLINE).pipe(Effect.flip);
        expect(refused.message).toMatch(/couldn't be read/);
      }
    }),
  );
});
