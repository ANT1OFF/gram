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

/** The model a hosted server opens `thread` on, while its machine lists `models`. */
const openedOn = (thread: Thread, models: ReadonlyArray<AgentModel> | undefined) =>
  pinFreshSessionModel(
    {} as never,
    { list: () => [{ id: MACHINE, name: "worker", models }] as never },
    {
      getSettings: Effect.succeed({ hosting: { enabled: true } } as never),
      updateThread: (_id, change) => Effect.succeed(change(thread)),
    },
    () => Effect.void,
    thread,
  ).pipe(Effect.map((pinned) => pinned.model.model));

describe("a hosted thread saved on a model family's name", () => {
  const resumed = threadOn({ agentSessionId: "session-1" });

  it.effect("resumes on that name while its machine, as a stopped one, reports no list", () =>
    Effect.gen(function* () {
      expect(yield* openedOn(resumed, undefined)).toBe("opus");
    }),
  );

  it.effect("resumes on the exact model once its machine lists one", () =>
    Effect.gen(function* () {
      expect(yield* openedOn(resumed, [OPUS])).toBe(OPUS.id);
    }),
  );

  it.effect("is refused by a running machine that lists no model of the family", () =>
    Effect.gen(function* () {
      const refused = yield* openedOn(resumed, []).pipe(Effect.flip);
      expect(refused._tag).toBe("AgentUnavailable");
    }),
  );

  it.effect("starts its first session only on an exact model", () =>
    Effect.gen(function* () {
      const refused = yield* openedOn(threadOn({}), undefined).pipe(Effect.flip);
      expect(refused.message).toMatch(/couldn't be read/);
    }),
  );
});
