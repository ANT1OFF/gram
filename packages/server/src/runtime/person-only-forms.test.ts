import { describe, expect, it } from "@effect/vitest";
import {
  RequestId,
  type QuestionRequest,
  type RequestAnswer,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";

import { answerAsk } from "../embedding/ask-answer.ts";
import { HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { makeRespondHandlers } from "../rpc/handlers/respond.ts";
import { FakeAgentControl, type FakeSession } from "./fake-agent.ts";
import { PersonsAnswer } from "./persons-answer.ts";
import { PERSON_ONLY_REFUSAL } from "./server-approvals.ts";
import { RuntimeTestLayer, waitFor } from "./test-harness.ts";
import { ThreadRuntimes } from "./thread-runtimes.ts";

const question = (id: string, personOnly: boolean): QuestionRequest => ({
  kind: "question",
  id: RequestId.make(id),
  questions: [{ question: "Which port?", header: "Port", options: [], multiSelect: false }],
  ...(personOnly ? { personOnly: true as const } : {}),
});

const ANSWER: RequestAnswer = { kind: "question", answers: { "Which port?": ["2525"] } };

const running = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    input: { text: "one" },
  });
  const session = yield* waitFor(
    "the first send",
    fake.latest(thread.id).pipe(Effect.map((s) => s.sent.length === 1 && s)),
  );
  return { threadId: thread.id, session };
});

const ask = (threadId: ThreadId, session: FakeSession, request: QuestionRequest) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* session.emit({ type: "request", request });
    const card = yield* waitFor(
      "the card",
      store
        .listRequests(threadId)
        .pipe(Effect.map((all) => all.find((each) => each.id === request.id) ?? false)),
    );
    return card.shown;
  });

const postAnswer = (threadId: ThreadId, requestId: string, shown: string | undefined) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const body = JSON.stringify({ threadId, requestId, answer: ANSWER, shown });
    const response = yield* answerAsk(
      { runtimes, store },
      HttpServerRequest.fromWeb(
        new Request("http://127.0.0.1/asks/answer", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          },
          body,
        }),
      ),
      { id: "p-2", name: "Member", role: "member" },
      "signed",
    );
    return HttpServerResponse.toWeb(response).status;
  });

describe("an agent's form takes only a person's answer", () => {
  it.effect("takes the answer a person gives in Gram's own window, alone or among many", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const handlers = makeRespondHandlers(store, runtimes);
      const { threadId, session } = yield* running;
      const alone = yield* ask(threadId, session, question("alone", true));
      yield* handlers["thread.respond"]({
        threadId,
        requestId: RequestId.make("alone"),
        answer: ANSWER,
        ...(alone === undefined ? {} : { shown: alone }),
      });
      const many = yield* ask(threadId, session, question("many", true));
      const [given] = yield* handlers["thread.respondMany"]({
        answers: [
          {
            threadId,
            requestId: RequestId.make("many"),
            answer: ANSWER,
            ...(many === undefined ? {} : { shown: many }),
          },
        ],
      });
      expect(given).toMatchObject({ ok: true });
      expect(session.responses.map((each) => each.requestId)).toEqual(["alone", "many"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("takes the answer of a member who reaches the card in an app Gram is mounted in", () =>
    Effect.gen(function* () {
      const { threadId, session } = yield* running;
      const shown = yield* ask(threadId, session, question("form", true));
      expect(yield* postAnswer(threadId, "form", shown)).toBe(200);
      expect(session.responses).toEqual([{ requestId: "form", answer: ANSWER }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("refuses an answer from anything but a person's own action, alone or among many", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { threadId, session } = yield* running;
      const shown = yield* ask(threadId, session, question("form", true));

      const alone = yield* runtimes
        .respond(threadId, RequestId.make("form"), ANSWER, shown)
        .pipe(Effect.flip);
      expect(alone.message).toBe(PERSON_ONLY_REFUSAL);
      const [many] = yield* runtimes.respondMany([
        {
          threadId,
          requestId: RequestId.make("form"),
          answer: ANSWER,
          ...(shown === undefined ? {} : { shown }),
        },
      ]);
      expect(many).toMatchObject({ ok: false });
      expect(session.responses).toEqual([]);

      yield* runtimes
        .respond(threadId, RequestId.make("form"), ANSWER, shown)
        .pipe(Effect.provideService(PersonsAnswer, true));
      expect(session.responses).toEqual([{ requestId: "form", answer: ANSWER }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("answers a plain question from anywhere, as before", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const { threadId, session } = yield* running;
      const shown = yield* ask(threadId, session, question("plain", false));
      yield* runtimes.respond(threadId, RequestId.make("plain"), ANSWER, shown);
      expect(session.responses).toEqual([{ requestId: "plain", answer: ANSWER }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("opens every session offering the agent's forms", () =>
    Effect.gen(function* () {
      const { session } = yield* running;
      expect(session.options.personAnswersForms).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
