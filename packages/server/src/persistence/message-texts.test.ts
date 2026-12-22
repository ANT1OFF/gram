import { describe, expect, it } from "@effect/vitest";
import { MESSAGE_USER, type Thread, type ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SqlClient } from "../platform/unstable.ts";
import { TEXTS_START } from "./message-texts.ts";
import { ThreadStore } from "./thread-store.ts";

const id = "t" as ThreadId;
const text = (value: string) => ({ type: "text", text: value });
const call = (type: string, toolName: string, state: string, input: object) => ({
  type,
  ...(type === "dynamic-tool" ? { toolName } : {}),
  toolCallId: `${toolName}-${state}`,
  state,
  input,
  output: "ok",
});

const seeded = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
  yield* store.insertThread({
    id,
    projectId: project.id,
    title: "t",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/work/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
  } as unknown as Thread);
  const say = (messageId: string, role: "user" | "assistant", parts: ReadonlyArray<object>) =>
    store.upsertMessage(id, { id: messageId, role, parts } as never);
  yield* say("u1", "user", [text("hi")]);
  yield* say("a1", "assistant", []);
  yield* say("u2", "user", [text("hi again")]);
  yield* say("a2", "assistant", [
    text("Wrote C:\\tmp\\r.md"),
    {
      type: "dynamic-tool",
      toolName: "Read",
      toolCallId: "c",
      state: "input-available",
      input: { path: "/etc/hosts", type: "text", text: "not said" },
    },
    text("yo"),
  ]);
  return { store, say };
});

const withStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie)));

describe("messageTextsAfter", () => {
  it.effect("gives what each message says, and nothing its tools were given", () =>
    withStore(
      Effect.gen(function* () {
        const { store } = yield* seeded;
        const said = yield* store.messageTextsAfter(id, TEXTS_START, 10);
        expect(said.map((message) => [message.id, message.texts])).toEqual([
          ["u1", ["hi"]],
          ["a1", []],
          ["u2", ["hi again"]],
          ["a2", ["Wrote C:\\tmp\\r.md", "yo"]],
        ]);
      }),
    ),
  );

  it.effect("counts a message sent to the person, and no other tool's text", () =>
    withStore(
      Effect.gen(function* () {
        const { store, say } = yield* seeded;
        yield* say("a3", "assistant", [
          text("Done."),
          call("dynamic-tool", MESSAGE_USER, "output-available", { text: "See /tmp/a.md" }),
          call(`tool-${MESSAGE_USER}`, MESSAGE_USER, "output-available", { text: "And /tmp/b.md" }),
          call("dynamic-tool", MESSAGE_USER, "output-error", { text: "/tmp/refused.md" }),
          call("dynamic-tool", MESSAGE_USER, "output-available", { text: ["/tmp/list.md"] }),
          call("dynamic-tool", "mcp__crm__send", "output-available", { text: "/tmp/other.md" }),
        ]);
        const said = yield* store.messageTextsAfter(id, TEXTS_START, 10);
        expect(said.at(-1)?.texts).toEqual(["Done.", "See /tmp/a.md", "And /tmp/b.md"]);
      }),
    ),
  );

  it.effect("reads on from a place by pages, a rewritten message coming last", () =>
    withStore(
      Effect.gen(function* () {
        const { store, say } = yield* seeded;
        const said = yield* store.messageTextsAfter(id, TEXTS_START, 10);
        expect(yield* store.messageTextsAfter(id, TEXTS_START, 3)).toEqual(said.slice(0, 3));
        expect(yield* store.messageTextsAfter(id, said[2]!, 3)).toEqual(said.slice(3));
        expect(yield* store.messageTextsAfter(id, said.at(-1)!, 3)).toEqual([]);

        yield* say("a1", "assistant", [text("done")]);
        const since = yield* store.messageTextsAfter(id, said.at(-1)!, 3);
        expect(since.map((message) => [message.id, message.texts])).toEqual([["a1", ["done"]]]);
      }),
    ),
  );

  it.effect("pages through messages that share a revision, and an unreadable one", () =>
    withStore(
      Effect.gen(function* () {
        const { store } = yield* seeded;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE messages SET rev = 9 WHERE thread_id = ${id}`;
        yield* sql`UPDATE messages SET message = 'not json' WHERE thread_id = ${id} AND id = 'u2'`;
        const first = yield* store.messageTextsAfter(id, TEXTS_START, 2);
        const second = yield* store.messageTextsAfter(id, first.at(-1)!, 2);
        expect([...first, ...second].map((message) => message.id)).toEqual([
          "u1",
          "a1",
          "u2",
          "a2",
        ]);
        expect(second[0]?.texts).toEqual([]);
      }),
    ),
  );
});
