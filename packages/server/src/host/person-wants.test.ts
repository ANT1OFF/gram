import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { personAnswers, personsRuntimes } from "./person-wants.ts";

describe("the runtimes as a person uses them", () => {
  it.effect("say the thread is wanted before each act, and pass the act on as it is", () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = [];
      const call =
        (name: string) =>
        (...args: ReadonlyArray<unknown>) =>
          Effect.sync(() => void seen.push([name, ...args]));
      const names = [
        "send",
        "sendOrJoin",
        "sendNotice",
        "steer",
        "steerQueued",
        "editQueued",
        "respond",
        "startSession",
        "restartSession",
        "startFreshOn",
      ] as const;
      const runtimes = personsRuntimes(
        {
          ...Object.fromEntries(names.map((name) => [name, call(name)])),
          respondMany: call("respondMany"),
          sideChats: { ask: call("ask") },
        } as unknown as ThreadRuntimesShape,
        { lookAgain: (id) => void seen.push(id) },
      );
      const id = ThreadId.make("t-1");
      for (const name of names) {
        const act = runtimes[name] as unknown as (...args: unknown[]) => Effect.Effect<void>;
        const asked = act(id, "a", "b");
        expect(seen.splice(0)).toEqual([]);
        yield* asked;
        expect(seen.splice(0)).toEqual([id, [name, id, "a", "b"]]);
      }
      const answers = [{ threadId: id }, { threadId: ThreadId.make("t-2") }] as never;
      yield* runtimes.respondMany(answers);
      expect(seen.splice(0)).toEqual(["t-1", "t-2", ["respondMany", answers]]);
      yield* runtimes.sideChats.ask(id, "why?" as never);
      expect(seen.splice(0)).toEqual([id, ["ask", id, "why?"]]);
      yield* personAnswers(
        { answerQuestionAsUser: () => Effect.succeed({ threadId: id }) } as never,
        { lookAgain: (of) => void seen.push(of) },
      )({} as never);
      expect(seen).toEqual([id]);
    }),
  );
});
