// Branching and rewinding a thread, over a real socket and with real git: a server built as
// `main.ts` builds it (the fake agent, a database in memory), called as an embedding platform does.

import { afterAll, describe, expect, layer } from "@effect/vitest";
import type { Checkout, GramUIMessage, MessageId, Thread, ThreadId } from "@gram/contracts";
import { captureLogs } from "@gram/agents/testing/logs";
import { CHECKPOINT_REF_PREFIX } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { EventHub } from "../events/event-hub.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { eventually, makeRepo, removeDir, run, tempDir } from "../git/test-repo.ts";
import { GitTurnHooksLive } from "../git/turn-hooks.ts";
import { ServerLayer, serverPort } from "../http/server.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { HttpServer } from "../platform/unstable.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import {
  BRANCH_AT_WORK,
  CODING_ONLY,
  NO_SUCH_POINT,
  REWIND_AT_WORK,
  WENT_ON,
} from "../runtime/thread-points.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { call } from "./inbound-call.testing.ts";
import { ActingPerson } from "./person.ts";
import { threadIdOfBranch } from "./thread-branches.ts";
import { FILES_NOT_SAVED, FOLDER_SHARED, INSIDE_A_TURN, MAIN_FOLDER } from "./thread-rewinds.ts";

const TOKEN = "embed-points-token-0123456789abcdef";
const ADA = { id: "user-1", name: "Ada" };
const GRACE = { id: "user-2", name: "Grace" };

const tmp = tempDir();
afterAll(() => removeDir(tmp));

const clones = join(tmp, "clones");
for (const name of ["api", "web"]) {
  makeRepo(join(clones, `${name}-tmp`));
  renameSync(join(clones, `${name}-tmp`, "repo"), join(clones, name));
}

const testLayer = ServerLayer.pipe(
  Layer.provideMerge(FakeAgentAdapter),
  Layer.provide(GitTurnHooksLive),
  Layer.provide(gitPlatformTest()),
  Layer.provide(
    ServerConfig.layer({
      ...TEST_CONFIG,
      embedding: true,
      embed: { inboundToken: TOKEN, repoEvents: "poll" },
      dataDir: join(tmp, "data"),
    }),
  ),
  Layer.orDie,
  Layer.provideMerge(captureLogs({ printWarnings: true }).layer),
);

const post = (path: string, body: object) =>
  Effect.gen(function* () {
    const at = serverPort(yield* HttpServer.HttpServer);
    const told = yield* call(at, `/embed/v1/${path}`, { token: TOKEN, body });
    return { status: told.status, body: JSON.parse(told.body) as Record<string, unknown> };
  });
const branch = (body: object) => post("thread-branches", { person: ADA, ...body });
const rewind = (body: object) => post("thread-rewinds", { person: ADA, ...body });

const words = (messages: ReadonlyArray<GramUIMessage>) =>
  messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "text"
        ? [part.text]
        : part.type === "data-session-restart"
          ? [`retold: ${part.data.retold ?? part.data.conversationLost}`]
          : [],
    ),
  );

const wordsIn = (threadId: ThreadId) =>
  Effect.gen(function* () {
    return words(yield* (yield* ThreadStore).listMessages(threadId));
  });

const idle = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* eventually(
      "idle",
      runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
    );
    yield* runtimes.filesSettled(threadId);
  });

/** The session that took the thread's latest message saying `text`, and what it read. */
const sentTo = (threadId: ThreadId, text: string) =>
  Effect.gen(function* () {
    const control = yield* FakeAgentControl;
    return yield* eventually(
      `"${text}" sent`,
      Effect.sync(() => {
        const session = control.sessions.findLast(
          (each) =>
            each.options.threadId === threadId &&
            each.sent.some((input) => input.text.includes(text)),
        );
        return (
          session && {
            session,
            read: session.sent.findLast((input) => input.text.includes(text))!.text,
          }
        );
      }),
    );
  });

const readIn = (dir: string | undefined, name: string) => {
  const path = join(dir ?? "", name);
  return dir !== undefined && existsSync(path) ? readFileSync(path, "utf8") : undefined;
};

const files = (thread: Thread) => {
  const [web] = thread.extraCheckouts ?? [];
  return {
    api: readIn(thread.checkout.path, "notes.txt"),
    web: readIn(web?.path, "notes.txt"),
  };
};
const writeNotes = (thread: Thread, text: string) => {
  writeFileSync(join(thread.checkout.path, "notes.txt"), text);
  for (const other of thread.extraCheckouts ?? [])
    writeFileSync(join(other.path, "notes.txt"), text);
};

const turn = (thread: Thread, text: string, reply: string, notes: string) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    yield* runtimes.send(thread.id, { text });
    const { session } = yield* sentTo(thread.id, text);
    writeNotes(thread, notes);
    yield* session.completeTurn(reply);
    yield* idle(thread.id);
  });

let starts = 0;

/** Each turn writes notes in every checkout. Only tests of the conversation use one checkout. */
const firstTurn = (repositories: "api" | "both") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const text = `first ask ${++starts}`;
    const worktree = (name: string): Checkout => {
      const repoRoot = join(clones, name);
      const path = join(repoRoot, ".worktrees", `start-${starts}`);
      run(repoRoot, "worktree", "add", "--quiet", "-b", `start-${starts}`, path, "main");
      return { kind: "worktree", path, repoRoot, branch: `start-${starts}`, base: "main" };
    };
    const web = repositories === "both" ? worktree("web") : undefined;
    if (web) yield* store.ensureProject({ root: join(clones, "web"), name: "web" });
    const thread = yield* runtimes
      .create({
        projectRoot: join(clones, "api"),
        checkout: worktree("api"),
        ...(web && { extraCheckouts: [web], additionalDirectories: [web.path] }),
        mode: "acceptEdits",
        input: { text },
      })
      .pipe(Effect.provideService(ActingPerson, ADA.id));
    const { session } = yield* sentTo(thread.id, text);
    writeNotes(thread, "one\n");
    yield* session.completeTurn("first reply");
    yield* idle(thread.id);
    return { thread, ask: text };
  });

// Authorization only needs a real thread and a message to branch or rewind.
const forAccess = Effect.gen(function* () {
  const { thread } = yield* firstTurn("api");
  const [, a1] = yield* (yield* ThreadStore).listMessages(thread.id);
  return { thread, a1: a1! };
});

const prepareThread = (repositories: "api" | "both") =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const { thread, ask } = yield* firstTurn(repositories);
    run(thread.checkout.path, "add", "-A");
    run(thread.checkout.path, "commit", "--quiet", "-m", "committed after the first turn");
    yield* turn(thread, "second ask", "second reply", "two\n");
    const [u1, a1, u2, a2] = yield* store.listMessages(thread.id);
    return { thread, u1: u1!, a1: a1!, u2: u2!, a2: a2!, ask };
  });

const twoTurns = prepareThread("both");
const conversation = prepareThread("api");

// Only the branch cases that read an unchanged source share these two expensive turns.
// Their child threads, sessions, branch keys and real worktrees are still separate.
const branchSource = Effect.runSync(Effect.cached(twoTurns));

const threadOf = (body: Record<string, unknown>) =>
  Effect.gen(function* () {
    return yield* (yield* ThreadStore).getThread(body["threadId"] as ThreadId);
  });

layer(testLayer, { excludeTestServices: true })("a point of a thread", (it) => {
  describe("to branch it at", () => {
    it.effect("keeps an agent's message, its files and its session, in worktrees of its own", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, a1, ask } = yield* branchSource;
        const body = { key: "b-agent", threadId: thread.id, messageId: a1.id };
        const made = yield* branch(body);
        const id = threadIdOfBranch(ADA.id, "b-agent");
        const named = `thread/${id.slice(0, 8)}`;
        expect(made).toEqual({
          status: 200,
          body: {
            threadId: id,
            created: true,
            branch: named,
            conversation: "kept",
            files: "point",
          },
        });
        const made1 = yield* threadOf(made.body);
        expect(made1).toMatchObject({
          title: `${thread.title} (branch)`,
          startedBy: ADA.id,
          mode: "acceptEdits",
          model: thread.model,
          forkedFrom: { threadId: thread.id },
          branchedAt: { messageId: a1.id, conversation: "kept", files: "point" },
        });
        expect(made1.role).toBeUndefined();
        expect(files(made1)).toEqual({ api: "one\n", web: "one\n" });
        expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
        for (const checkout of [made1.checkout, ...made1.extraCheckouts!])
          expect(run(checkout.path, "branch", "--show-current").trim()).toBe(named);
        expect(made1.additionalDirectories).toEqual([made1.extraCheckouts![0]!.path]);
        // The first turn ended before its files were committed, so neither is that commit here.
        expect(run(made1.checkout.path, "log", "-1", "--format=%s")).not.toContain("committed");
        expect(yield* runtimes.status(id)).toBe("cold");
        expect(yield* wordsIn(id)).toEqual([ask, "first reply"]);

        expect(yield* branch(body)).toMatchObject({
          status: 200,
          body: { threadId: id, created: false, branch: named, conversation: "kept" },
        });

        yield* runtimes.send(id, { text: "go another way" });
        const { session, read } = yield* sentTo(id, "go another way");
        expect(session.options).toMatchObject({
          resumeId: (yield* store.getThread(thread.id)).agentSessionId,
          fork: true,
          resumeAt: a1.metadata!.agentMessageIds!.at(-1),
          cwd: made1.checkout.path,
          instructions: expect.stringContaining(`(${thread.checkout.path}, `),
        });
        expect(read).not.toContain("second");
        expect(yield* wordsIn(thread.id)).toEqual([
          ask,
          "first reply",
          "second ask",
          "second reply",
        ]);
      }),
    );

    it.effect("leaves a person's message out and sends the words given instead", () =>
      Effect.gen(function* () {
        const { thread, a1, u2, ask } = yield* branchSource;
        const made = yield* branch({
          key: "b-person",
          threadId: thread.id,
          messageId: u2.id,
          text: "second ask, in other words",
          typed: true,
          title: "The other way",
          mode: "plan",
          attachments: [{ name: "n.md", mediaType: "text/markdown", data: btoa("# N") }],
        });
        expect(made.body).toMatchObject({ created: true, conversation: "kept", files: "point" });
        const child = yield* threadOf(made.body);
        expect(child).toMatchObject({ title: "The other way", userNamed: true, mode: "plan" });
        const { session } = yield* sentTo(child.id, "in other words");
        expect(session.options).toMatchObject({
          fork: true,
          resumeAt: a1.metadata!.agentMessageIds!.at(-1),
        });
        expect(session.sent[0]!.attachments?.map(({ name }) => name)).toEqual(["n.md"]);
        // As the second turn began: committed since the first.
        expect(run(child.checkout.path, "log", "-1", "--format=%s")).toContain("committed");
        expect(files(child)).toEqual({ api: "one\n", web: "one\n" });
        expect(yield* wordsIn(child.id)).toEqual([
          ask,
          "first reply",
          "second ask, in other words",
        ]);
        yield* session.completeTurn("done");
        yield* idle(child.id);
      }),
    );

    it.effect("starts over from the very first message", () =>
      Effect.gen(function* () {
        const { thread, u1 } = yield* branchSource;
        const made = yield* branch({
          key: "b-first",
          threadId: thread.id,
          messageId: u1.id,
          text: "begin again",
        });
        expect(made.body).toMatchObject({ conversation: "kept", files: "point" });
        const child = yield* threadOf(made.body);
        expect(files(child)).toEqual({ api: undefined, web: undefined });
        const { session, read } = yield* sentTo(child.id, "begin again");
        expect(session.options.resumeId).toBeUndefined();
        expect(read).not.toContain("first ask");
        yield* session.completeTurn("done");
        yield* idle(child.id);
      }),
    );

    it.effect("takes the whole of a thread at rest, with its files as they are now", () =>
      Effect.gen(function* () {
        const { thread, ask } = yield* twoTurns;
        writeNotes(thread, "edited by hand since\n");
        const made = yield* branch({ key: "b-whole", threadId: thread.id });
        expect(made.body).toMatchObject({ conversation: "kept", files: "point" });
        const child = yield* threadOf(made.body);
        expect(files(child)).toEqual({
          api: "edited by hand since\n",
          web: "edited by hand since\n",
        });
        expect(yield* wordsIn(child.id)).toEqual([
          ask,
          "first reply",
          "second ask",
          "second reply",
        ]);
        // A branch can be branched: of what it was given, there are no files of its own.
        const [, copied] = yield* (yield* ThreadStore).listMessages(child.id);
        const again = yield* branch({
          key: "b-again",
          threadId: child.id,
          messageId: copied!.id,
        });
        expect(again.body).toMatchObject({ conversation: "kept", files: "latest" });
        expect((yield* threadOf(again.body)).forkedFrom).toMatchObject({ threadId: child.id });
        expect(yield* wordsIn(again.body["threadId"] as ThreadId)).toEqual([ask, "first reply"]);
      }),
    );

    it.effect("is any before the running turn of a thread at work", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, a2, ask } = yield* twoTurns;
        yield* runtimes.send(thread.id, { text: "third ask" });
        const { session } = yield* sentTo(thread.id, "third ask");
        writeNotes(thread, "half done\n");
        const whole = yield* branch({ key: "b-work", threadId: thread.id });
        expect(whole.body).toMatchObject({ conversation: "kept", files: "point" });
        const child = yield* threadOf(whole.body);
        expect(files(child)).toEqual({ api: "two\n", web: "two\n" });
        expect(yield* wordsIn(child.id)).toEqual([
          ask,
          "first reply",
          "second ask",
          "second reply",
        ]);
        yield* runtimes.send(child.id, { text: "aside" });
        expect((yield* sentTo(child.id, "aside")).session.options.resumeAt).toBe(
          a2.metadata!.agentMessageIds!.at(-1),
        );

        const running = (yield* store.listMessages(thread.id)).at(-1)!;
        // Its own words are left out, so what is kept ends before the turn.
        const at = yield* branch({ key: "b-own", threadId: thread.id, messageId: running.id });
        expect(at.body).toMatchObject({ conversation: "kept", files: "point" });
        const half = "half" as MessageId;
        yield* session.emit(
          { type: "chunk", messageId: half, chunk: { type: "start", messageId: half } },
          { type: "chunk", messageId: half, chunk: { type: "text-start", id: "t" } },
          {
            type: "chunk",
            messageId: half,
            chunk: { type: "text-delta", id: "t", delta: "so far" },
          },
        );
        const atHalf = branch({ key: "b-half", threadId: thread.id, messageId: "half" });
        yield* eventually(
          "the reply begun",
          Effect.map(
            atHalf,
            ({ status, body }) => status === 409 && body["error"] === BRANCH_AT_WORK,
          ),
        );
        yield* session.emit({
          type: "chunk",
          messageId: half,
          chunk: { type: "text-end", id: "t" },
        });
        yield* eventually(
          "the reply stored",
          Effect.map(store.listMessages(thread.id), (all) => all.some(({ id }) => id === "half")),
        );
        expect(yield* atHalf).toMatchObject({ status: 409, body: { error: BRANCH_AT_WORK } });
        expect(
          yield* rewind({ threadId: thread.id, messageId: a2.id, files: false }),
        ).toMatchObject({ status: 409, body: { error: REWIND_AT_WORK } });
        expect(session.closed).toBe(false);
        yield* session.completeTurn("third reply");
        yield* idle(thread.id);
      }),
    );
  });

  describe("whose files aren't those of the thread", () => {
    it.effect("inside a turn is branched from the latest, and its files don't go back", () =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, u2, a2 } = yield* twoTurns;
        // As a person who wrote to the agent at work leaves it: one turn, two asks and two replies.
        const [asked] = (yield* store.storedMessages(thread.id, { afterSeq: 0, limit: 10 })).filter(
          ({ message }) => message.id === u2.id,
        );
        const said = (id: string, from: GramUIMessage) =>
          store.upsertMessage(thread.id, { ...from, id }, asked!.turnId as never);
        yield* said("steered", u2);
        yield* said("reply-to-it", a2);
        const made = yield* branch({ key: "b-inside", threadId: thread.id, messageId: a2.id });
        expect(made.body).toMatchObject({ created: true, files: "latest" });
        expect(
          yield* rewind({ threadId: thread.id, messageId: "steered", files: true }),
        ).toMatchObject({ status: 409, body: { error: INSIDE_A_TURN } });
        expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
        const end = yield* branch({
          key: "b-end",
          threadId: thread.id,
          messageId: "reply-to-it",
        });
        expect(end.body).toMatchObject({ files: "point" });
      }),
    );

    it.effect("beside a repository of its own is branched from the latest", () =>
      Effect.gen(function* () {
        const { thread, a2 } = yield* twoTurns;
        run(thread.checkout.path, "init", "-q", "nested");
        const nested = join(thread.checkout.path, "nested");
        run(nested, "config", "user.email", "test@example.com");
        run(nested, "config", "user.name", "Test");
        run(nested, "commit", "-q", "--allow-empty", "-m", "own");
        yield* turn(thread, "third ask", "third reply", "three\n");
        const at = yield* branch({ key: "b-nested", threadId: thread.id });
        expect(at.body).toMatchObject({ created: true, files: "latest" });
        const before = yield* branch({
          key: "b-before-nested",
          threadId: thread.id,
          messageId: a2.id,
        });
        expect(before.body).toMatchObject({ files: "point" });
        const back = yield* rewind({ threadId: thread.id, messageId: a2.id, files: true });
        expect(back.status).toBe(409);
        expect(back.body["error"]).toMatch(/^`nested`: a repository of its own/);
        expect(files(thread)).toEqual({ api: "three\n", web: "three\n" });
        expect((yield* wordsIn(thread.id)).at(-1)).toBe("third reply");
      }),
    );

    it.effect("in a folder that others use too don't go back", () =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, a1, ask } = yield* twoTurns;
        const refuses = (why: string) =>
          Effect.gen(function* () {
            const told = yield* rewind({ threadId: thread.id, messageId: a1.id, files: true });
            expect(told).toMatchObject({ status: 409, body: { error: why } });
            expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
            expect(yield* wordsIn(thread.id)).toHaveLength(4);
          });
        const { extraCheckouts: _extra, additionalDirectories: _dirs, ...own } = thread;
        const other = yield* store.insertThread({ ...own, id: `beside-${starts}` as ThreadId });
        yield* refuses(FOLDER_SHARED);
        yield* store.updateThread(other.id, (now) => ({ ...now, parked: true }));
        yield* store.updateThread(thread.id, (now) => ({
          ...now,
          checkout: { ...now.checkout, kind: "main" as const },
        }));
        yield* refuses(MAIN_FOLDER);
        const back = yield* rewind({ threadId: thread.id, messageId: a1.id, files: false });
        expect(back.body).toMatchObject({ rewound: true, files: "untouched" });
        expect(yield* wordsIn(thread.id)).toEqual([ask, "first reply"]);
      }),
    );
  });

  describe("no session of the agent's holds", () => {
    it.effect("is told to another agent, and nothing said after it is", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, a1 } = yield* branchSource;
        const made = yield* branch({
          key: "b-codex",
          threadId: thread.id,
          messageId: a1.id,
          model: { agent: "codex", model: "gpt-5-codex" },
        });
        expect(made.body).toMatchObject({ conversation: "retold", files: "point" });
        const child = yield* threadOf(made.body);
        expect(child.model).toMatchObject({ agent: "codex", model: "gpt-5-codex" });
        expect(child.forkedFrom).toEqual({ threadId: thread.id });
        expect((yield* wordsIn(child.id)).at(-1)).toBe("retold: branch");
        yield* runtimes.send(child.id, { text: "carry on" });
        const { session, read } = yield* sentTo(child.id, "carry on");
        expect(session.options.resumeId).toBeUndefined();
        expect(read).toContain("first ask");
        expect(read).toContain("first reply");
        expect(read).not.toContain("second");
        yield* session.completeTurn("done");
        yield* idle(child.id);
        yield* runtimes.send(child.id, { text: "and on" });
        expect((yield* sentTo(child.id, "and on")).read).not.toContain("first ask");
      }),
    );

    it.effect("keeps the session for another model of the same agent", () =>
      Effect.gen(function* () {
        const { thread, a1 } = yield* branchSource;
        const made = yield* branch({
          key: "b-model",
          threadId: thread.id,
          messageId: a1.id,
          model: { agent: thread.model.agent, model: "fake-haiku" },
          text: "with another model",
        });
        expect(made.body).toMatchObject({ conversation: "kept" });
        const { session } = yield* sentTo(made.body["threadId"] as ThreadId, "with another");
        expect(session.options).toMatchObject({ fork: true, model: { model: "fake-haiku" } });
      }),
    );

    it.effect("is told where a message has no id of the agent's, or is from before a handoff", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, a1, a2 } = yield* twoTurns;
        const { agentMessageIds: _ids, ...metadata } = a1.metadata!;
        yield* store.upsertMessage(thread.id, { ...a1, metadata });
        const noId = yield* branch({
          key: "b-no-id",
          threadId: thread.id,
          messageId: a1.id,
          text: "without an id",
        });
        expect(noId.body).toMatchObject({ conversation: "retold" });
        const first = yield* sentTo(noId.body["threadId"] as ThreadId, "without an id");
        expect(first.read).toContain("first reply");
        expect(first.read).not.toContain("second");

        yield* store.upsertMessage(thread.id, {
          id: "handoff",
          role: "assistant",
          parts: [
            {
              type: "data-session-restart",
              id: "h",
              data: { at: 1, conversationLost: "rebuilt" },
            },
          ],
          metadata: { createdAt: 1 },
        });
        yield* turn(thread, "third ask", "third reply", "three\n");
        const before = yield* branch({
          key: "b-before",
          threadId: thread.id,
          messageId: a2.id,
          text: "before the handoff",
        });
        expect(before.body).toMatchObject({ conversation: "retold" });
        const told = yield* sentTo(before.body["threadId"] as ThreadId, "before the handoff");
        expect(told.read).toContain("second reply");
        expect(told.read).not.toContain("third");
        // A rewind is no different: nothing is refused for the agent's sake.
        const back = yield* rewind({ threadId: thread.id, messageId: a2.id, files: true });
        expect(back.body).toEqual({ rewound: true, conversation: "retold", files: "point" });
        expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
        yield* runtimes.send(thread.id, { text: "after going back" });
        const after = yield* sentTo(thread.id, "after going back");
        expect(after.session.options.resumeId).toBeUndefined();
        expect(after.read).toContain("second reply");
        expect(after.read).not.toContain("third");
        yield* after.session.completeTurn("done");
        yield* idle(thread.id);
      }),
    );

    it.effect("is told once the session's own file turns out to be gone", () =>
      Effect.gen(function* () {
        const control = yield* FakeAgentControl;
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, a1 } = yield* conversation;
        const source = yield* store.getThread(thread.id);
        yield* control.setResumeNeedsTranscript(true);
        yield* Effect.addFinalizer(() => control.setResumeNeedsTranscript(false));
        yield* control.forgetTranscript(source.agentSessionId!);
        const made = yield* branch({ key: "b-gone", threadId: thread.id, messageId: a1.id });
        expect(made.body).toMatchObject({ created: true });
        const id = made.body["threadId"] as ThreadId;
        yield* runtimes.send(id, { text: "go on anyway" });
        const { session, read } = yield* sentTo(id, "go on anyway");
        expect(session.options.resumeId).toBeUndefined();
        expect(read).toContain("first reply");
        expect(read).not.toContain("second");
        expect((yield* store.getThread(id)).forkedFrom).toEqual({ threadId: thread.id });
      }).pipe(Effect.scoped),
    );
  });

  describe("to go back to", () => {
    it.effect("drops what came after it, tells of what went, and resumes there however late", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const hub = yield* EventHub;
        const { thread, a1, u2, a2, ask } = yield* twoTurns;
        const told = yield* hub
          .ownEvents((event) => event.type === "messages.removed", "a test")
          .pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
        const back = yield* rewind({ threadId: thread.id, messageId: a1.id, files: false });
        expect(back).toEqual({
          status: 200,
          body: { rewound: true, conversation: "kept", files: "untouched" },
        });
        expect([...(yield* Fiber.join(told))]).toEqual([
          { type: "messages.removed", threadId: thread.id, ids: [u2.id, a2.id] },
        ]);
        expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
        expect(yield* wordsIn(thread.id)).toEqual([ask, "first reply"]);
        expect(yield* runtimes.status(thread.id)).toBe("cold");

        const point = a1.metadata!.agentMessageIds!.at(-1);
        const { agentSessionId } = yield* store.getThread(thread.id);
        yield* runtimes.send(thread.id, { text: "another second ask" });
        const next = yield* sentTo(thread.id, "another second ask");
        expect(next.session.options).toMatchObject({ resumeId: agentSessionId, resumeAt: point });
        expect(next.session.options.fork).toBeUndefined();
        yield* next.session.completeTurn("another second reply");
        yield* idle(thread.id);
        // What it said since is the session's end now, so it is resumed there and not at the point.
        yield* runtimes.reloadSession(thread.id);
        yield* runtimes.send(thread.id, { text: "third ask" });
        const later = yield* sentTo(thread.id, "third ask");
        expect(later.session).not.toBe(next.session);
        expect(later.session.options.resumeAt).toBeUndefined();
        yield* later.session.completeTurn("third reply");
        yield* idle(thread.id);
      }),
    );

    it.effect("takes what waited to be sent with it, and the wait for a limit", () =>
      Effect.gen(function* () {
        const control = yield* FakeAgentControl;
        const runtimes = yield* ThreadRuntimes;
        const store = yield* ThreadStore;
        const { thread, a1, ask } = yield* conversation;
        yield* runtimes.send(thread.id, { text: "third ask" });
        const { session } = yield* sentTo(thread.id, "third ask");
        yield* session.emit({
          type: "turnEnd",
          reason: "error",
          error: "Rate limited",
          failure: { kind: "rateLimit", httpStatus: 429, retryable: true },
        });
        yield* eventually(
          "the wait",
          Effect.map(store.getThread(thread.id), ({ limitWait }) => limitWait !== undefined),
        );
        yield* runtimes.sendNotice(thread.id, "news", { text: "queued behind the limit" });
        expect(yield* store.listQueue(thread.id)).toHaveLength(1);
        const restored: Array<string> = [];
        yield* runtimes.observe({
          onFilesRestored: ({ id }) => Effect.sync(() => void restored.push(id)),
        });

        const back = yield* rewind({ threadId: thread.id, messageId: a1.id, files: true });
        expect(back.body).toMatchObject({ rewound: true, files: "point" });
        const after = yield* store.getThread(thread.id);
        expect(after.limitWait).toBeUndefined();
        expect(after.lastError).toBeUndefined();
        expect(yield* store.listQueue(thread.id)).toEqual([]);
        // The machine is asked to save the files again, for whoever reads the thread's changes.
        yield* eventually(
          "the files told of",
          Effect.sync(() => restored.length > 0),
        );
        expect(restored).toEqual([thread.id]);

        const sent = () =>
          control.sessions
            .filter(({ options }) => options.threadId === thread.id)
            .flatMap((each) => each.sent).length;
        const before = sent();
        yield* runtimes.resumeLimitWait(thread.id);
        yield* runtimes.releaseQueue(thread.id);
        yield* Effect.sleep("200 millis");
        expect(sent()).toBe(before);
        expect(yield* runtimes.status(thread.id)).toBe("cold");
        expect(yield* wordsIn(thread.id)).toEqual([ask, "first reply"]);
      }).pipe(Effect.scoped),
    );

    it.effect("is refused where the thread went on since it was looked at", () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { thread, a1 } = yield* conversation;
        const point = yield* runtimes.rewindPoint(thread.id, a1.id);
        yield* turn(thread, "third ask", "third reply", "three\n");
        let put = false;
        const refused = yield* Effect.flip(
          runtimes.rewindTo(point, {
            put: Effect.sync(() => void (put = true)),
            back: Effect.void,
          }),
        );
        expect(refused.message).toBe(WENT_ON);
        expect(put).toBe(false);
        expect((yield* wordsIn(thread.id)).at(-1)).toBe("third reply");
        expect(yield* runtimes.status(thread.id)).toBe("idle");
      }),
    );

    it.effect("puts the files of every repository back when asked, before a person's words", () =>
      Effect.gen(function* () {
        const { thread, u2, u1, ask } = yield* twoTurns;
        const back = yield* rewind({ threadId: thread.id, messageId: u2.id, files: true });
        expect(back.body).toEqual({ rewound: true, conversation: "kept", files: "point" });
        expect(files(thread)).toEqual({ api: "one\n", web: "one\n" });
        expect(yield* wordsIn(thread.id)).toEqual([ask, "first reply"]);
        // The words went with it, so there is nothing to go back to there twice.
        expect(yield* rewind({ threadId: thread.id, messageId: u2.id, files: true })).toMatchObject(
          { status: 409, body: { error: NO_SUCH_POINT } },
        );
        const start = yield* rewind({ threadId: thread.id, messageId: u1.id, files: true });
        expect(start.body).toEqual({ rewound: true, conversation: "kept", files: "point" });
        expect(files(thread)).toEqual({ api: undefined, web: undefined });
        expect(yield* wordsIn(thread.id)).toEqual([]);
      }),
    );

    it.effect(
      "without saved files refuses to restore them, and a branch says its are the latest",
      () =>
        Effect.gen(function* () {
          const { thread, a1, ask } = yield* twoTurns;
          // One repository without them is enough: nothing goes half back.
          const web = thread.extraCheckouts![0]!.path;
          const refs = run(
            web,
            "for-each-ref",
            "--format=%(refname)",
            `${CHECKPOINT_REF_PREFIX}/${thread.id}/`,
          )
            .split("\n")
            .filter((each) => each !== "");
          expect(refs.length).toBeGreaterThan(0);
          for (const ref of refs) run(web, "update-ref", "-d", ref);
          expect(
            yield* rewind({ threadId: thread.id, messageId: a1.id, files: true }),
          ).toMatchObject({ status: 409, body: { error: FILES_NOT_SAVED } });
          expect(files(thread)).toEqual({ api: "two\n", web: "two\n" });
          expect(yield* wordsIn(thread.id)).toEqual([
            ask,
            "first reply",
            "second ask",
            "second reply",
          ]);
          const made = yield* branch({ key: "b-latest", threadId: thread.id, messageId: a1.id });
          expect(made.body).toMatchObject({ conversation: "kept", files: "latest" });
          const child = yield* threadOf(made.body);
          expect(run(child.checkout.path, "rev-parse", "HEAD")).toBe(
            run(thread.checkout.path, "rev-parse", "HEAD"),
          );
          expect(files(child)).toEqual({ api: "one\n", web: undefined });
        }),
    );
  });

  it.effect(
    "is refused in words where it isn't theirs, isn't a coding thread's or isn't there",
    () =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const { thread, a1 } = yield* forAccess;
        const at = { threadId: thread.id, messageId: a1.id };
        for (const body of [
          { ...at, key: "has a space" },
          { ...at },
          { key: "k", threadId: "" },
          { ...at, key: "k", messageId: 4 },
          { ...at, key: "k", text: " " },
          { ...at, key: "k", model: "opus" },
          { ...at, key: "k", mode: "dontAsk" },
          { ...at, key: "k", attachments: [{ name: "a.md", mediaType: "text/plain", data: "" }] },
          { ...at, key: "k", person: undefined },
        ])
          expect((yield* branch(body)).status, JSON.stringify(body)).toBe(400);
        for (const body of [at, { ...at, files: "yes" }, { files: true, threadId: thread.id }])
          expect((yield* rewind(body)).status, JSON.stringify(body)).toBe(400);
        expect((yield* branch({ key: "none", threadId: "no-such-thread" })).status).toBe(404);
        expect(
          yield* branch({ key: "none", threadId: thread.id, messageId: "no-such-message" }),
        ).toMatchObject({ status: 409, body: { error: NO_SUCH_POINT } });

        const refuses = (change: Partial<Thread>, why: string) =>
          Effect.gen(function* () {
            yield* store.updateThread(thread.id, (now) => ({ ...now, ...change }));
            for (const told of [
              yield* branch({ ...at, key: "refused" }),
              yield* rewind({ ...at, files: false }),
            ])
              expect(told).toMatchObject({ status: 409, body: { error: why } });
            yield* store.updateThread(thread.id, (now) => {
              const rest: Record<string, unknown> = { ...now };
              for (const key of Object.keys(change)) delete rest[key];
              return rest as Thread;
            });
          });
        yield* refuses({ role: "orchestrator" }, CODING_ONLY.orchestrator);
        yield* refuses({ profile: { charter: "Answer mail." } }, CODING_ONLY.agent);
      }),
  );

  it.effect("is a reader's to branch and not to rewind, and stays between the same people", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { thread, a1 } = yield* forAccess;
      const id = "private-source" as ThreadId;
      const { extraCheckouts: _extra, additionalDirectories: _dirs, ...own } = thread;
      yield* store.insertThread({
        ...own,
        id,
        startedBy: ADA.id,
        readableBy: ADA.id,
        readers: [GRACE.id],
      });
      yield* store.upsertMessage(id, a1);
      const at = { threadId: id, messageId: a1.id };
      expect((yield* branch({ ...at, key: "p-out", person: { id: "user-9" } })).status).toBe(404);
      expect((yield* rewind({ ...at, files: false, person: GRACE })).status).toBe(409);
      const made = yield* branch({ ...at, key: "p-reader", person: GRACE });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      expect(yield* threadOf(made.body)).toMatchObject({
        startedBy: GRACE.id,
        readableBy: GRACE.id,
        readers: [ADA.id],
      });
    }),
  );
});
