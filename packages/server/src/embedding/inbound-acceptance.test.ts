// The embedding seams end to end, over a real socket: a server built as `main.ts` builds it (the
// fake agent, real git over a temp repository, a database in memory), called the way an embedding
// platform's services call it.

import { afterAll, describe, expect, layer } from "@effect/vitest";
import {
  GramRpcs,
  type PrStatus,
  type RequestId,
  type ServerEvent,
  type ThreadId,
} from "@gram/contracts";
import { Pr } from "@gram/git";
import { captureLogs } from "@gram/agents/testing/logs";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ServerConfig } from "../config.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { EventHub } from "../events/event-hub.ts";
import { eventually, makeRepo, removeDir, run, tempDir } from "../git/test-repo.ts";
import { HttpServer, RpcClient, RpcSerialization, Socket } from "../platform/unstable.ts";
import { IDENTITY_HEADER } from "../http/fronted-identity.ts";
import { makeTestProxy } from "../http/fronted-identity.testing.ts";
import { LaunchToken, ServerLayer, serverPort } from "../http/server.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentAdapter, FakeAgentControl } from "../runtime/fake-agent.ts";
import { TurnHooks } from "../runtime/hooks.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ORIGIN_KEY_HEADER } from "../http/auth.ts";
import { call, localOrigins } from "./inbound-call.testing.ts";
import { threadIdOfStart } from "./thread-starts.ts";

const TOKEN = "embed-acceptance-token-0123456789abcdef";

const tmp = tempDir();
afterAll(() => removeDir(tmp));

const port = Effect.map(HttpServer.HttpServer, serverPort);

/** The app's own connection: the launch cookie from loopback, over `/ws`. */
const appClient = Effect.gen(function* () {
  const at = yield* port;
  const { token, originKey } = yield* LaunchToken;
  const boot = yield* call(at, `/?boot=${token}`, { method: "GET", host: `127.0.0.1:${at}` });
  expect(boot.status).toBe(302);
  const cookie = boot.cookie.split(";")[0] ?? "";
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(Socket.layerWebSocket(`ws://127.0.0.1:${at}/ws`)),
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor)(
          (url) =>
            new (globalThis.WebSocket as unknown as new (
              url: string,
              init: { headers: Record<string, string> },
            ) => globalThis.WebSocket)(url, {
              headers: { cookie, [ORIGIN_KEY_HEADER]: originKey },
            }),
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
    ),
  );
  return yield* RpcClient.make(GramRpcs).pipe(Effect.provideContext(protocol));
});

const SCHEDULER_TOKEN = "scheduler-acceptance-token-0123456789";

/**
 * The deployment's scheduler: it keeps each timer it is told of, and calls the server back when
 * `ring` says a timer's time has come.
 */
const scheduler = {
  timers: new Map<string, number>(),
  calls: [] as Array<{ readonly method: string; readonly path: string; readonly auth?: string }>,
  /** The pull requests the server last said it waits on. */
  waits: undefined as unknown,
};
const schedulerServer = createServer((req, res) => {
  let text = "";
  req.on("data", (chunk: Buffer) => (text += chunk.toString()));
  req.on("end", () => {
    const key = decodeURIComponent((req.url ?? "").replace("/v1/timers/", ""));
    scheduler.calls.push({
      method: req.method ?? "",
      path: req.url ?? "",
      ...(req.headers.authorization === undefined ? {} : { auth: req.headers.authorization }),
    });
    if (req.url === "/v1/repo-waits") scheduler.waits = JSON.parse(text);
    else if (req.method === "PUT")
      scheduler.timers.set(key, (JSON.parse(text) as { atMs: number }).atMs);
    if (req.method === "DELETE") scheduler.timers.delete(key);
    res.writeHead(200).end();
  });
});
await new Promise<void>((resolve) => schedulerServer.listen(0, "127.0.0.1", resolve));
afterAll(() => void schedulerServer.close());
const schedulerUrl = `http://127.0.0.1:${(schedulerServer.address() as AddressInfo).port}/v1`;

const STORE_TOKEN = "object-store-acceptance-token-0123456789";

/** The deployment's object store: what it was given, by key, and the token it was given with. */
const bucket = { objects: new Map<string, string>(), auths: new Set<string | undefined>() };
const bucketServer = createServer((req, res) => {
  const chunks: Array<Buffer> = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    const url = new URL(req.url ?? "", "http://store");
    bucket.auths.add(req.headers.authorization);
    if (url.searchParams.has("prefix")) {
      return void res.writeHead(200).end(JSON.stringify({ keys: [] }));
    }
    if (req.method === "PUT") {
      bucket.objects.set(
        decodeURIComponent(url.pathname.replace("/v1/objects/", "")),
        Buffer.concat(chunks).toString(),
      );
    }
    res.writeHead(req.method === "PUT" ? 204 : 404).end();
  });
});
await new Promise<void>((resolve) => bucketServer.listen(0, "127.0.0.1", resolve));
afterAll(() => void bucketServer.close());
const bucketUrl = `http://127.0.0.1:${(bucketServer.address() as AddressInfo).port}/v1`;

const badge = (checks: PrStatus["checks"]): PrStatus => ({
  number: 7,
  state: "OPEN",
  url: "https://github.com/acme/web/pull/7",
  title: "Add the thing",
  isDraft: false,
  checks,
  headMatches: true,
  aheadOfPr: false,
});

/** What GitHub would say of the repository's PR, and how often it was asked. */
const github = { checks: "pending" as PrStatus["checks"], asked: 0 };

const MockPr = Layer.succeed(Pr, {
  status: () =>
    Effect.sync(() => {
      github.asked++;
      return badge(github.checks);
    }),
  checks: () => Effect.succeed([]),
  prime: () => Effect.void,
  seenChecks: () => Effect.succeed(undefined),
  detail: () => Effect.succeed({ available: false }),
});

const server = (config: Partial<Parameters<typeof ServerConfig.layer>[0]>) =>
  ServerLayer.pipe(
    Layer.provideMerge(FakeAgentAdapter),
    Layer.provide(TurnHooks.layerNoop),
    Layer.provide(gitPlatformTest({ pr: MockPr })),
    Layer.provide(ServerConfig.layer({ ...TEST_CONFIG, ...config })),
    Layer.orDie,
    Layer.provideMerge(captureLogs({ printWarnings: true }).layer),
  );

const embed = {
  repoEvents: "pushed" as const,
  inboundToken: TOKEN,
  scheduler: { url: schedulerUrl, token: SCHEDULER_TOKEN },
  objectStore: { url: bucketUrl, token: STORE_TOKEN },
};

const repoEvent = { events: [{ repo: "acme/web", number: 7, kind: "check" }] };

// Its own data folder: the attachments it is given are kept there before they are sent on.
// Sign-in through a fronting proxy takes people's requests. The deployment's own service still
// gets in by its token, and a person's statement opens none of its paths.
const proxy = makeTestProxy();
layer(
  server({
    embedding: true,
    embed: { repoEvents: "poll", inboundToken: TOKEN },
    frontedIdentity: proxy.config,
    dataDir: join(tmp, "fronted"),
  }),
  { excludeTestServices: true },
)("an embedded server with sign-in through a proxy", (it) => {
  it.effect("takes the service's token on its inbound paths, and no person's statement", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const service = yield* call(at, "/embed/v1/settings", { token: TOKEN, method: "GET" });
      expect(service.status).toBe(200);
      expect(JSON.parse(service.body)).toHaveProperty("settings");
      expect((yield* call(at, "/embed/v1/settings", { method: "GET" })).status).toBe(401);
      const wrong = yield* call(at, "/embed/v1/settings", {
        token: "x".repeat(TOKEN.length),
        method: "GET",
      });
      expect(wrong.status).toBe(401);
      // A member is let in as a person, and a person has no such path, with the token or without.
      const member = { [IDENTITY_HEADER]: proxy.statement({ sub: "user-1", role: "member" }) };
      for (const token of [TOKEN, undefined]) {
        const asPerson = yield* call(at, "/embed/v1/settings", {
          ...(token === undefined ? {} : { token }),
          method: "GET",
          headers: member,
        });
        expect(asPerson.status).toBe(404);
        expect(asPerson.body).not.toContain("settings");
      }
      // The token still opens nothing else: everything else needs a statement.
      expect((yield* call(at, "/", { token: TOKEN, method: "GET" })).status).toBe(401);
    }),
  );
});

/** What the agent reads of a message the platform wrote for Ada: her name above her words. */
const adaWrote = (text: string) => `[Written by Ada.]\n${text}`;

/** Grace with clones of acme/api and acme/web, and a start in both. */
const readyToStart = Effect.gen(function* () {
  const store = yield* ThreadStore;
  // Clones already there are taken as they are: nothing here reaches GitHub.
  const clones = join(tmp, "start-clones");
  for (const name of ["api", "web"]) {
    if (existsSync(join(clones, name))) continue;
    const repo = join(clones, name);
    makeRepo(join(clones, `${name}-tmp`));
    renameSync(join(clones, `${name}-tmp`, "repo"), repo);
    run(repo, "remote", "add", "origin", `https://github.com/acme/${name}`);
  }
  yield* store.updateSettings(
    (settings) => ({ ...settings, agents: { ...settings.agents, cloneFolder: clones } }),
    [["agents", "cloneFolder"]],
  );
  const person = { id: "user-8", name: "Grace" };
  const start = {
    person,
    key: "s-1",
    repositories: ["acme/api", "https://github.com/acme/web"],
    text: "Rename the endpoint in both.",
    mode: "bypassPermissions",
  };
  return { clones, person, start };
});

layer(server({ embedding: true, embed, dataDir: join(tmp, "data") }), {
  excludeTestServices: true,
})("an embedded server", (it) => {
  describe("its inbound paths", () => {
    it.effect("take a service's bearer token, whatever Host it was reached by", () =>
      Effect.gen(function* () {
        const at = yield* port;
        const none = yield* call(at, "/embed/v1/repo-events", { body: repoEvent });
        expect(none.status).toBe(401);
        const wrong = yield* call(at, "/embed/v1/repo-events", {
          token: "x".repeat(TOKEN.length),
          body: repoEvent,
        });
        expect(wrong.status).toBe(401);
        const ok = yield* call(at, "/embed/v1/repo-events", { token: TOKEN, body: repoEvent });
        expect(ok.status).toBe(200);
        expect(JSON.parse(ok.body)).toMatchObject({ accepted: 1 });
      }),
    );

    it.effect("refuse a browser, a path they don't have and a body that isn't one", () =>
      Effect.gen(function* () {
        const at = yield* port;
        const browser = yield* call(at, "/embed/v1/repo-events", {
          token: TOKEN,
          body: repoEvent,
          headers: { origin: "https://attacker.example" },
        });
        expect(browser.status).toBe(403);
        expect((yield* call(at, "/embed/v1/nothing", { token: TOKEN })).status).toBe(404);
        expect(
          (yield* call(at, "/embed/v1/repo-events", { token: TOKEN, method: "GET" })).status,
        ).toBe(405);
        for (const body of [{}, { events: [] }, { events: [{ repo: "no-slash" }] }]) {
          const refused = yield* call(at, "/embed/v1/repo-events", { token: TOKEN, body });
          expect(refused.status).toBe(400);
        }
        // The token opens these paths and nothing else.
        expect((yield* call(at, "/ws", { token: TOKEN, method: "GET" })).status).toBe(403);
        expect((yield* call(at, "/", { token: TOKEN, method: "GET" })).status).toBe(403);
      }),
    );
  });

  it.effect(
    "gives a thread at rest the platform's note as a turn, once, however often it is sent",
    () =>
      Effect.gen(function* () {
        const at = yield* port;
        const runtimes = yield* ThreadRuntimes;
        const control = yield* FakeAgentControl;
        const repo = makeRepo(join(tmp, "notes"));
        const thread = yield* runtimes.create({
          projectRoot: repo,
          checkout: { kind: "main", path: repo },
        });
        const note = {
          threadId: thread.id,
          key: "ask-1:answered",
          text: "The approval was given.",
        };

        for (const body of [
          { ...note, threadId: "" },
          { ...note, key: "has a space" },
          { ...note, text: "  " },
          { ...note, text: "x".repeat(4001) },
        ]) {
          expect((yield* call(at, "/embed/v1/thread-notes", { token: TOKEN, body })).status).toBe(
            400,
          );
        }
        const missing = yield* call(at, "/embed/v1/thread-notes", {
          token: TOKEN,
          body: { ...note, threadId: "no-such-thread" },
        });
        expect(missing.status).toBe(404);
        expect((yield* call(at, "/embed/v1/thread-notes", { body: note })).status).toBe(401);

        // The thread has no session: the note opens one, and the call waits for the agent to take it.
        const first = yield* call(at, "/embed/v1/thread-notes", { token: TOKEN, body: note }).pipe(
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* eventually(
          "the note sent to the agent",
          control.latest(thread.id).pipe(
            Effect.map((session) => session.sent.some((input) => input.text.includes(note.text))),
            Effect.orElseSucceed(() => false),
          ),
        );
        const session = yield* control.latest(thread.id);
        const sent = session.sent.find((input) => input.text.includes(note.text));
        expect(sent?.text).toContain("not from a person");
        yield* session.completeTurn("Trying it again.");
        const answered = yield* Fiber.join(first);
        expect(answered.status).toBe(200);
        expect(JSON.parse(answered.body)).toEqual({ delivered: true });

        // Sent again, as a caller that never heard the answer would: delivered, and not sent twice.
        const again = yield* call(at, "/embed/v1/thread-notes", { token: TOKEN, body: note });
        expect(JSON.parse(again.body)).toEqual({ delivered: true });
        yield* Effect.sleep("200 millis");
        expect(session.sent.filter((input) => input.text.includes(note.text))).toHaveLength(1);

        // Nobody known's words, and from outside only where the platform says exactly that.
        const store = yield* ThreadStore;
        for (const [fromOutside, untold] of [
          [undefined, true],
          ["yes", true],
          [true, false],
        ] as const) {
          const fresh = yield* runtimes.create({
            projectRoot: repo,
            checkout: { kind: "main", path: repo },
          });
          const said = { ...note, threadId: fresh.id, key: `mark-${fromOutside}`, fromOutside };
          yield* call(at, "/embed/v1/thread-notes", { token: TOKEN, body: said }).pipe(
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* eventually(
            "the note's words kept",
            Effect.map(store.threadWords(fresh.id), (words) => words.unknown),
          );
          expect((yield* store.threadWords(fresh.id)).untold, String(fromOutside)).toBe(untold);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "takes a person's message for a thread, once per key, as theirs, and stops its turn",
    () =>
      Effect.gen(function* () {
        const at = yield* port;
        const runtimes = yield* ThreadRuntimes;
        const control = yield* FakeAgentControl;
        const store = yield* ThreadStore;
        const repo = makeRepo(join(tmp, "messages"));
        const thread = yield* runtimes.create({
          projectRoot: repo,
          checkout: { kind: "main", path: repo },
        });
        const person = { id: "user-7", name: "Ada" };
        const message = { threadId: thread.id, person, key: "m-1", text: "Look at the tests." };

        for (const body of [
          { ...message, threadId: "" },
          { ...message, person: undefined },
          { ...message, person: { id: "has a space" } },
          { ...message, key: "has:colon" },
          { ...message, text: " " },
          { ...message, text: "x".repeat(20_001) },
          { ...message, mode: "shout" },
          { ...message, conversation: { id: "has a space" } },
          { ...message, conversation: { id: "slack:C1", channel: "C1" } },
          // A claim is the host's own flag on its message, never part of a conversation reference.
          { ...message, conversation: { id: "slack:C1", claim: true } },
          { ...message, conversation: { id: "slack:C1" }, claimConversation: "yes" },
          { ...message, claimConversation: true },
          { ...message, attachments: {} },
          { ...message, attachments: [{ name: "a.png", mediaType: "image/png", data: "%%%" }] },
          { ...message, attachments: [{ name: "a.png", mediaType: "png", data: "AAAA" }] },
          { ...message, attachments: [{ name: "a.png", mediaType: "image/png", data: "" }] },
          {
            ...message,
            attachments: Array.from({ length: 11 }, () => ({
              name: "a.txt",
              mediaType: "text/plain",
              data: "AAAA",
            })),
          },
        ]) {
          const refused = yield* call(at, "/embed/v1/thread-messages", { token: TOKEN, body });
          expect(refused.status).toBe(400);
        }
        const missing = yield* call(at, "/embed/v1/thread-messages", {
          token: TOKEN,
          body: { ...message, threadId: "no-such-thread" },
        });
        expect(missing.status).toBe(404);
        expect((yield* call(at, "/embed/v1/thread-messages", { body: message })).status).toBe(401);

        // At rest: sent now, as the person's own words. Several people may write as one from outside,
        // so whose they are isn't known, sent or steered.
        expect((yield* store.threadWords(thread.id)).unknown).toBe(false);
        const sent = yield* call(at, "/embed/v1/thread-messages", { token: TOKEN, body: message });
        expect(sent.status).toBe(200);
        expect(JSON.parse(sent.body)).toEqual({ queued: false });
        yield* eventually(
          "the message sent to the agent",
          control.latest(thread.id).pipe(
            Effect.map((session) =>
              session.sent.some((input) => input.text === adaWrote(message.text)),
            ),
            Effect.orElseSucceed(() => false),
          ),
        );
        const session = yield* control.latest(thread.id);
        // The page that asked for it knows its copy by the key.
        expect(
          (yield* store.listMessages(thread.id)).flatMap(
            ({ metadata }) => metadata?.clientMessageId ?? [],
          ),
        ).toEqual([message.key]);
        expect((yield* store.threadWords(thread.id)).unknown).toBe(true);
        // Sent again under its key, as a caller that never heard the answer would: one message.
        const again = yield* call(at, "/embed/v1/thread-messages", { token: TOKEN, body: message });
        expect(JSON.parse(again.body)).toEqual({ queued: false });
        expect(session.sent.filter((input) => input.text === adaWrote(message.text))).toHaveLength(
          1,
        );
        const recorded = yield* store.listActorEvents();
        expect(recorded).toContainEqual(
          expect.objectContaining({
            action: "thread.send",
            threadId: thread.id,
            actor: { id: "user-7", name: "Ada", role: "member" },
          }),
        );

        // A turn is running: queued behind it, or steered into it.
        const queued = yield* call(at, "/embed/v1/thread-messages", {
          token: TOKEN,
          body: { ...message, key: "m-2", text: "And the docs." },
        });
        expect(JSON.parse(queued.body)).toEqual({ queued: true });
        const steered = yield* call(at, "/embed/v1/thread-messages", {
          token: TOKEN,
          body: { ...message, key: "m-3", text: "Skip the lint step.", mode: "steer" },
        });
        expect(steered.status).toBe(200);
        expect(session.steered.map((input) => input.text)).toContain(
          adaWrote("Skip the lint step."),
        );

        // One the agent may have taken stays in the conversation, is never queued, and is answered
        // as unconfirmed rather than refused, so nobody sends it again. One it refuses is queued
        // once, and a later one waits behind it.
        const steering = (key: string, text: string) =>
          call(at, "/embed/v1/thread-messages", {
            token: TOKEN,
            body: { ...message, key, text, mode: "steer" },
          });
        const queuedTimes = (text: string) =>
          Effect.map(
            store.listQueue(thread.id),
            (queue) => queue.filter((item) => item.input.text.includes(text)).length,
          );
        yield* control.setSteerFails("unconfirmed");
        const unsure = yield* steering("m-u", "Perhaps taken.");
        expect(unsure.status).toBe(200);
        expect(JSON.parse(unsure.body)).toEqual({ queued: false, unconfirmed: true });
        expect((yield* steering("m-u", "Perhaps taken.")).body).toBe(unsure.body);
        expect(yield* queuedTimes("Perhaps taken.")).toBe(0);
        const inConversation = (text: string) =>
          Effect.map(
            store.listMessages(thread.id),
            (messages) => JSON.stringify(messages).split(text).length - 1,
          );
        expect(yield* inConversation("Perhaps taken.")).toBe(1);
        yield* control.setSteerFails(true);
        const refusedSteer = yield* steering("m-r", "Refused mid-turn.");
        expect(JSON.parse(refusedSteer.body)).toEqual({ queued: true });
        expect(yield* queuedTimes("Refused mid-turn.")).toBe(1);
        yield* control.setSteerFails(false);
        const behind = yield* steering("m-b", "Sent after it.");
        expect(JSON.parse(behind.body)).toEqual({ queued: true });
        expect(yield* queuedTimes("Sent after it.")).toBe(1);

        // From one of the platform's conversations: the thread owns it as the message goes in.
        const conversation = { id: "slack:T1/C2/1700000000.000100", label: "Slack · #runbooks" };
        const owned = [{ ...conversation, lastActiveAt: expect.any(Number) }];
        const fromChat = yield* call(at, "/embed/v1/thread-messages", {
          token: TOKEN,
          body: { ...message, key: "m-c", text: "From the channel.", conversation },
        });
        expect(fromChat.status).toBe(200);
        expect((yield* store.getThread(thread.id)).conversations).toEqual(owned);

        // Another thread the host sends one from it to doesn't take it, unless the host claims it
        // for that thread: then it moves there, and the first thread owns it no longer.
        const second = yield* runtimes.create({
          projectRoot: repo,
          checkout: { kind: "main", path: repo },
        });
        const toSecond = { ...message, threadId: second.id, text: "From the channel again." };
        expect(
          (yield* call(at, "/embed/v1/thread-messages", {
            token: TOKEN,
            body: { ...toSecond, key: "m-c2", conversation },
          })).status,
        ).toBe(200);
        expect((yield* store.getThread(thread.id)).conversations).toEqual(owned);
        expect((yield* store.getThread(second.id)).conversations).toBeUndefined();
        expect(
          (yield* call(at, "/embed/v1/thread-messages", {
            token: TOKEN,
            body: { ...toSecond, key: "m-c3", conversation, claimConversation: true },
          })).status,
        ).toBe(200);
        expect((yield* store.getThread(second.id)).conversations).toEqual(owned);
        expect((yield* store.getThread(thread.id)).conversations).toBeUndefined();
        // A message that reaches a thread any other way, as an agent's, a tool's or a client's
        // does, carries no claim and moves nothing.
        yield* runtimes.send(thread.id, { text: "Mine again?", conversation });
        expect((yield* store.getThread(second.id)).conversations).toEqual(owned);
        expect((yield* store.getThread(thread.id)).conversations).toBeUndefined();

        // With files: kept in the thread's attachments folder and given to the agent as its own
        // attachments are; sent again under its key, the same files at the same paths.
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
        const quiet = yield* runtimes.create({
          projectRoot: repo,
          checkout: { kind: "main", path: repo },
        });
        const withFiles = {
          ...message,
          threadId: quiet.id,
          key: "m-f",
          text: "What is in the screenshot?",
          attachments: [
            { name: "screen shot.png", mediaType: "image/png", data: png.toString("base64") },
            { name: "notes.md", mediaType: "text/markdown", data: btoa("# Notes") },
          ],
        };
        expect(
          (yield* call(at, "/embed/v1/thread-messages", { token: TOKEN, body: withFiles })).status,
        ).toBe(200);
        expect(
          (yield* call(at, "/embed/v1/thread-messages", { token: TOKEN, body: withFiles })).status,
        ).toBe(200);
        const carried = yield* eventually(
          "the files with the message",
          Effect.sync(() => {
            const found = control.sessions
              .flatMap((each) => each.sent)
              .filter((input) => input.text === adaWrote(withFiles.text));
            return found.length > 0 && found;
          }),
        );
        expect(carried).toHaveLength(1);
        const attached = carried[0]!.attachments ?? [];
        expect(attached.map(({ name, mediaType }) => ({ name, mediaType }))).toEqual([
          { name: "screen shot.png", mediaType: "image/png" },
          { name: "notes.md", mediaType: "text/markdown" },
        ]);
        for (const each of attached)
          expect(each.path.startsWith(join(tmp, "data", "attachments", quiet.id) + "/")).toBe(true);
        expect(readFileSync(attached[0]!.path).equals(png)).toBe(true);
        // Other bytes under the same key are another message, refused, and the first file stays.
        const swapped = yield* call(at, "/embed/v1/thread-messages", {
          token: TOKEN,
          body: {
            ...withFiles,
            attachments: [{ ...withFiles.attachments[0]!, data: btoa("not a png") }],
          },
        });
        expect(swapped.status).toBe(409);
        expect(readFileSync(attached[0]!.path).equals(png)).toBe(true);

        // At a card, neither a steer nor an interrupt goes past it: only the user's own composer's
        // does (`pastCard`), and the person's message waits for the turn's end.
        yield* session.emit({
          type: "request",
          request: {
            kind: "approval",
            id: "req-embed" as RequestId,
            toolName: "Bash",
            displayName: "Bash",
            input: { command: "git push" },
            suggestions: [],
          },
        });
        yield* eventually(
          "the card",
          runtimes.status(thread.id).pipe(Effect.map((status) => status === "needsApproval")),
        );
        const steeredBefore = session.steered.length;
        const interruptsBefore = session.interrupts;
        for (const [key, mode] of [
          ["m-4", "steer"],
          ["m-5", "interrupt"],
        ] as const) {
          const atCard = yield* call(at, "/embed/v1/thread-messages", {
            token: TOKEN,
            body: { ...message, key, text: `At the card: ${mode}`, mode },
          });
          expect(JSON.parse(atCard.body)).toEqual({ queued: true });
        }
        expect(session.steered).toHaveLength(steeredBefore);
        expect(session.interrupts).toBe(interruptsBefore);
        expect(yield* runtimes.status(thread.id)).toBe("needsApproval");

        // Stopped by the person: the turn is interrupted.
        const before = session.interrupts;
        const stopped = yield* call(at, "/embed/v1/thread-interrupt", {
          token: TOKEN,
          body: { threadId: thread.id, person },
        });
        expect(stopped.status).toBe(200);
        expect(JSON.parse(stopped.body)).toEqual({ interrupted: true });
        expect(session.interrupts).toBeGreaterThan(before);
        expect(
          (yield* call(at, "/embed/v1/thread-interrupt", {
            token: TOKEN,
            body: { threadId: "no-such-thread", person },
          })).status,
        ).toBe(404);

        // Any other thread than an orchestrator starts fresh only onto a model, and the body is
        // checked first.
        const fresh = (body: Record<string, unknown>) =>
          call(at, "/embed/v1/thread-fresh-session", { token: TOKEN, body });
        expect((yield* fresh({ threadId: thread.id, person, checkpoint: "no" })).status).toBe(400);
        expect((yield* fresh({ threadId: thread.id, person, model: "opus" })).status).toBe(400);
        expect((yield* fresh({ threadId: "no-such-thread", person })).status).toBe(404);
        const plain = yield* fresh({ threadId: thread.id, person, checkpoint: false });
        expect(plain.status).toBe(409);
        expect(JSON.parse(plain.body).error).toContain("name `model`");
        // Onto a model, it is the thread's own Start fresh, which waits for the turn here.
        const onto = yield* fresh({
          threadId: thread.id,
          person,
          model: { agent: "codex", model: "fake-opus" },
        });
        expect(onto.status).toBe(409);
        expect(JSON.parse(onto.body).error).toContain("Wait for this turn");

        // A resume after a lost machine is refused for a thread no lost machine cut off.
        const resume = (body: Record<string, unknown>) =>
          call(at, "/embed/v1/thread-resume-machine-lost", { token: TOKEN, body });
        expect((yield* resume({ threadId: thread.id })).status).toBe(400);
        expect((yield* resume({ threadId: "no-such-thread", person })).status).toBe(404);
        const notLost = yield* resume({ threadId: thread.id, person });
        expect(notLost.status).toBe(409);
        expect(JSON.parse(notLost.body).error).toContain("lost machine");
      }).pipe(Effect.scoped),
  );

  it.effect("deletes a thread for good, open or closed, and says so again when asked again", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const repo = makeRepo(join(tmp, "deletes"));
      const made = Effect.gen(function* () {
        const thread = yield* runtimes.create({
          projectRoot: repo,
          checkout: { kind: "main", path: repo },
        });
        yield* store.upsertMessage(
          thread.id,
          {
            id: `m-${thread.id}`,
            role: "user",
            parts: [{ type: "text", text: "my unforgettable zebra" }],
          },
          undefined,
        );
        const files = join(tmp, "data", "attachments", thread.id);
        mkdirSync(files, { recursive: true });
        writeFileSync(join(files, "passport.txt"), "zebra");
        return thread;
      });
      const remove = (threadId: unknown, token: string | undefined = TOKEN) =>
        call(at, "/embed/v1/thread-deletes", { token, body: { threadId } });
      const kept = yield* made;
      const open = yield* made;
      const closed = yield* made;
      yield* runtimes.close(closed.id);
      expect(yield* store.listClosed).toHaveLength(1);

      expect((yield* call(at, "/embed/v1/thread-deletes", { body: {} })).status).toBe(401);
      for (const id of ["", "..", "../data", "a/b", 7, undefined])
        expect((yield* remove(id)).status).toBe(400);
      for (const id of [open.id, closed.id, open.id, "never-was"]) {
        const deleted = yield* remove(id);
        expect(deleted.status).toBe(200);
        expect(JSON.parse(deleted.body)).toEqual({ deleted: true });
      }

      expect(yield* store.listClosed).toEqual([]);
      expect(yield* store.listMessages(kept.id)).toHaveLength(1);
      for (const { id } of [open, closed]) {
        expect((yield* store.getThread(id).pipe(Effect.option))._tag).toBe("None");
        expect(yield* store.listMessages(id)).toEqual([]);
        expect(existsSync(join(tmp, "data", "attachments", id))).toBe(false);
      }
      expect(existsSync(join(tmp, "data", "attachments", kept.id))).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("tells only the platform whether another person wrote in a thread", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const repo = makeRepo(join(tmp, "writers"));
      const thread = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
      });
      yield* store.addThreadWords(thread.id, { people: ["user-7"], outside: [undefined] });
      const body = { person: "user-7", threadId: thread.id };
      expect((yield* call(at, "/embed/v1/thread-writers", { body })).status).toBe(401);
      const asked = yield* call(at, "/embed/v1/thread-writers", { token: TOKEN, body });
      expect(asked.status).toBe(200);
      expect(JSON.parse(asked.body)).toEqual({ othersWrote: false });
    }).pipe(Effect.scoped),
  );

  it.effect("gives a thread back only to a person who reaches it, and settles it for them", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const repo = makeRepo(join(tmp, "exports"));
      const thread = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
        readableBy: "user-7",
      });
      const ada = { id: "user-7", name: "Ada" };
      const grace = { id: "user-8", name: "Grace" };
      // Someone else's thread is as if there were none, to export and to settle alike.
      for (const [path, body] of [
        ["/embed/v1/thread-exports", { person: grace, threadId: thread.id }],
        [
          "/embed/v1/thread-settles",
          { person: grace, threadId: thread.id, exportedAt: Date.now(), to: "Grace's laptop" },
        ],
      ] as const) {
        expect((yield* call(at, path, { token: TOKEN, body })).status).toBe(404);
        expect((yield* call(at, path, { body })).status).toBe(401);
      }
      expect(
        (yield* call(at, "/embed/v1/thread-exports", {
          token: TOKEN,
          body: { person: ada, threadId: "" },
        })).status,
      ).toBe(400);
      // A settle names an export this server made: never one from later than now.
      expect(
        (yield* call(at, "/embed/v1/thread-settles", {
          token: TOKEN,
          body: { person: ada, threadId: thread.id, exportedAt: Date.now() + 86_400_000, to: "X" },
        })).status,
      ).toBe(400);
      // Its own person is answered by the move itself: here, a repository with no origin to
      // carry its edits.
      const refused = yield* call(at, "/embed/v1/thread-exports", {
        token: TOKEN,
        body: { person: ada, threadId: thread.id },
      });
      expect(refused.status).toBe(409);
      expect(JSON.parse(refused.body).error).toContain("no origin");
    }),
  );

  it.effect(
    "starts a person's thread in repositories, a worktree in each on one branch, once per key",
    () =>
      Effect.gen(function* () {
        const at = yield* port;
        const control = yield* FakeAgentControl;
        const store = yield* ThreadStore;
        const { person, start } = yield* readyToStart;
        for (const body of [
          { ...start, repositories: [] },
          { ...start, repositories: ["not a repo"] },
          { ...start, person: undefined },
          { ...start, text: "" },
          { ...start, branch: "--force" },
          { ...start, model: "opus" },
          { ...start, mode: "dontAsk" },
        ]) {
          const refused = yield* call(at, "/embed/v1/thread-starts", { token: TOKEN, body });
          expect(refused.status).toBe(400);
        }
        expect((yield* call(at, "/embed/v1/thread-starts", { body: start })).status).toBe(401);

        const made = yield* call(at, "/embed/v1/thread-starts", { token: TOKEN, body: start });
        expect(made.status).toBe(200);
        const answered = JSON.parse(made.body) as { threadId: ThreadId; branch: string };
        expect(answered).toMatchObject({ created: true });
        const thread = yield* store.getThread(answered.threadId);
        expect(thread.checkout).toMatchObject({ kind: "worktree", branch: answered.branch });
        expect(thread.mode).toBe("bypassPermissions");
        // What a start naming no model opens on is what the person is told before sending one.
        const named = yield* call(at, "/embed/v1/thread-start-model", {
          token: TOKEN,
          body: { person },
        });
        expect(named.status).toBe(200);
        expect(JSON.parse(named.body)).toEqual({
          model: { agent: thread.model.agent, model: thread.model.model },
          mode: (yield* store.getSettings).agents.defaultMode,
        });
        expect(thread.extraCheckouts).toEqual([
          expect.objectContaining({ kind: "worktree", branch: answered.branch }),
        ]);
        expect(thread.additionalDirectories).toEqual([thread.extraCheckouts![0]!.path]);
        const opened = yield* eventually(
          "the first message sent to the agent",
          Effect.sync(() =>
            control.sessions.find(
              (session) =>
                session.options.threadId === thread.id &&
                session.sent.some((input) => input.text === start.text),
            ),
          ),
        );
        yield* opened.completeTurn();
        expect(yield* store.listActorEvents()).toContainEqual(
          expect.objectContaining({
            action: "thread.create",
            threadId: thread.id,
            actor: { id: "user-8", name: "Grace", role: "member" },
          }),
        );

        // Sent again under its key: the same thread, nothing made.
        const again = yield* call(at, "/embed/v1/thread-starts", { token: TOKEN, body: start });
        expect(JSON.parse(again.body)).toEqual({
          threadId: thread.id,
          created: false,
          branch: answered.branch,
        });
      }).pipe(Effect.scoped),
  );

  it.effect("sends the first message once when a start is asked twice at once", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const control = yield* FakeAgentControl;
      const { start } = yield* readyToStart;
      // Two at once under one key: one thread, and its first message sent once.
      const twice = { ...start, key: "start-at-once", text: "Only once, please." };
      const both = yield* Effect.all(
        [1, 2].map(() => call(at, "/embed/v1/thread-starts", { token: TOKEN, body: twice })),
        { concurrency: "unbounded" },
      );
      expect(both.map(({ status }) => status)).toEqual([200, 200]);
      const ids = both.map(({ body }) => (JSON.parse(body) as { threadId: ThreadId }).threadId);
      expect(new Set(ids).size).toBe(1);
      const sentTo = () =>
        control.sessions
          .filter((session) => session.options.threadId === ids[0])
          .flatMap((session) => session.sent.filter((input) => input.text === twice.text));
      yield* eventually(
        "its first message",
        Effect.sync(() => sentTo()[0]),
      );
      yield* Effect.sleep("300 millis");
      expect(sentTo()).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("goes on with a branch the first repository already has, or starts nothing", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const store = yield* ThreadStore;
      const { clones, start, person } = yield* readyToStart;
      const origins = yield* localOrigins(tmp, clones);
      const post = (key: string, branch: unknown) =>
        call(at, "/embed/v1/thread-starts", { token: TOKEN, body: { ...start, key, branch } });
      const started = (key: string) =>
        store.getThread(threadIdOfStart(person.id, key)).pipe(Effect.option);
      const api = join(clones, "api");
      const web = join(clones, "web");
      const theirs = run(api, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Half done").trim();
      const onOrigin = (branch: string) =>
        run(api, "push", "-q", join(origins, "api"), `${theirs}:refs/heads/${branch}`);
      for (const branch of ["fix/half-done", "fix/taken", "fix/ahead"]) onOrigin(branch);

      const made = yield* post("s-there", { existing: "fix/half-done" });
      expect(JSON.parse(made.body)).toMatchObject({ created: true, branch: "fix/half-done" });
      const thread = yield* store.getThread(threadIdOfStart(person.id, "s-there"));
      expect(run(thread.checkout.path, "rev-parse", "HEAD").trim()).toBe(theirs);
      expect(thread.checkout.branch).toBe("fix/half-done");
      expect(thread.extraCheckouts?.map(({ branch }) => branch)).toEqual(["fix/half-done"]);

      // The other repository's own folder is on it, so nothing starts and what was made goes.
      run(web, "switch", "-qc", "fix/taken");
      const taken = yield* post("s-taken", { existing: "fix/taken" });
      run(web, "switch", "-q", "main");
      expect(taken.status).toBe(409);
      expect(existsSync(join(api, ".worktrees", "fix-taken"))).toBe(false);
      expect(yield* started("s-taken")).toMatchObject({ _tag: "None" });

      // The other repository has it too: it goes on there as well, unless it is the default there.
      const alsoTheirs = run(web, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Web").trim();
      onOrigin("fix/both");
      run(web, "push", "-q", join(origins, "web"), `${alsoTheirs}:refs/heads/fix/both`);
      expect((yield* post("s-both", { existing: "fix/both" })).status).toBe(200);
      const both = yield* store.getThread(threadIdOfStart(person.id, "s-both"));
      expect(
        [both.checkout, ...(both.extraCheckouts ?? [])].map(({ path }) =>
          run(path, "rev-parse", "HEAD").trim(),
        ),
      ).toEqual([theirs, alsoTheirs]);
      onOrigin("develop");
      run(web, "push", "-q", join(origins, "web"), "main:refs/heads/develop");
      run(join(origins, "web"), "symbolic-ref", "HEAD", "refs/heads/develop");
      const itsDefault = yield* post("s-develop", { existing: "develop" });
      expect(itsDefault.status).toBe(409);
      expect(itsDefault.body).toContain("develop is the default branch of web");
      for (const repository of [api, web])
        expect(existsSync(join(repository, ".worktrees", "develop"))).toBe(false);
      expect(yield* started("s-develop")).toMatchObject({ _tag: "None" });
      const unpushed = run(api, "commit-tree", "HEAD^{tree}", "-p", theirs, "-m", "Mine").trim();
      run(api, "branch", "fix/ahead", unpushed);
      for (const [key, existing, why] of [
        ["s-gone", "fix/never-was", "fix/never-was isn't a branch at origin"],
        ["s-default", "main", "main is the default branch"],
        ["s-ahead", "fix/ahead", "aren't at origin"],
      ] as const) {
        const refused = yield* post(key, { existing });
        expect(refused.status, existing).toBe(409);
        expect(refused.body).toContain(why);
        expect(existsSync(join(api, ".worktrees", existing.replace("/", "-")))).toBe(false);
        expect(yield* started(key)).toMatchObject({ _tag: "None" });
      }
      expect(run(api, "rev-parse", "fix/ahead").trim()).toBe(unpushed);
      for (const wrong of [{}, { existing: "a..b" }, { existing: 1 }, "a..b"])
        expect((yield* post("s-wrong", wrong)).status).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a start's files to the agent with its first message", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const control = yield* FakeAgentControl;
      const { start, person } = yield* readyToStart;
      const post = (body: object) =>
        call(at, "/embed/v1/thread-starts", { token: TOKEN, body: { ...start, ...body } });
      const notes = { name: "notes.md", mediaType: "text/markdown", data: btoa("# Notes") };
      expect((yield* post({ key: "s-bad", attachments: [{ name: "a" }] })).status).toBe(400);

      // Past what a call without files may carry.
      const large = { ...notes, name: "large.txt", data: btoa("x".repeat(600_000)) };
      const body = { key: "s-files", text: "Read the notes.", attachments: [notes, large] };
      const made = JSON.parse((yield* post(body)).body);
      expect(made).toMatchObject({ created: true, attached: 2 });
      expect(JSON.parse((yield* post(body)).body)).toMatchObject({ created: false, attached: 2 });
      const sent = yield* eventually(
        "its first message",
        Effect.sync(() =>
          control.sessions
            .flatMap((session) => session.sent)
            .find((input) => input.text === body.text),
        ),
      );
      expect(sent.attachments?.map(({ name }) => name)).toEqual(["notes.md", "large.txt"]);
      expect(readFileSync(sent.attachments![0]!.path, "utf8")).toBe("# Notes");

      // A thread made without them, as by a server that predates them, never says it has them.
      const bare = { key: "s-bare", text: "Read it later." };
      expect(JSON.parse((yield* post(bare)).body)).not.toHaveProperty("attached");
      const asked = yield* post({ ...bare, attachments: [notes] });
      expect(JSON.parse(asked.body)).toMatchObject({ created: false });
      expect(JSON.parse(asked.body)).not.toHaveProperty("attached");

      // A caller hears that its body is too large while it still sends it.
      const huge = yield* call(at, "/embed/v1/thread-interrupt", {
        token: TOKEN,
        body: { filler: "x".repeat(20_000_000) },
      });
      expect(huge.status).toBe(413);

      // One whose files can't be written is not made, and leaves nothing behind.
      const lost = join(tmp, "data", "attachments", threadIdOfStart(person.id, "s-lost"));
      writeFileSync(lost, "In the way.");
      expect((yield* post({ key: "s-lost", attachments: [notes] })).status).toBe(409);
      expect(existsSync(lost)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("goes on with a start whose caller left", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const control = yield* FakeAgentControl;
      const { clones, start, person } = yield* readyToStart;
      // Its caller leaves half way: it goes on, and sends its message without being asked again.
      const left = { ...start, key: "start-left", text: "Go on without me." };
      const leftId = threadIdOfStart(person.id, left.key);
      const leaving = httpRequest({
        host: "127.0.0.1",
        port: at,
        path: "/embed/v1/thread-starts",
        method: "POST",
        agent: false,
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      });
      leaving.on("error", () => undefined);
      leaving.end(JSON.stringify(left));
      yield* eventually(
        "its branch",
        Effect.sync(() =>
          run(join(clones, "api"), "branch", "--list", `thread/${leftId.slice(0, 8)}`) === ""
            ? undefined
            : true,
        ),
      );
      leaving.destroy();
      yield* eventually(
        "the message of a start whose caller left",
        Effect.sync(() =>
          control.sessions.find(
            (session) =>
              session.options.threadId === leftId &&
              session.sent.some((input) => input.text === left.text),
          ),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("takes a start that failed again under its key", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const { clones, start } = yield* readyToStart;
      // One that failed can be tried again under its key, once what stopped it is put right.
      const late = { ...start, key: "start-late", repositories: ["acme/late"] };
      mkdirSync(join(clones, "late"));
      writeFileSync(join(clones, "late", "note.txt"), "In the way.");
      const failed = yield* call(at, "/embed/v1/thread-starts", { token: TOKEN, body: late });
      expect(failed.status).toBe(409);
      removeDir(join(clones, "late"));
      makeRepo(join(clones, "late-tmp"));
      renameSync(join(clones, "late-tmp", "repo"), join(clones, "late"));
      run(join(clones, "late"), "remote", "add", "origin", "https://github.com/acme/late");
      const retried = yield* call(at, "/embed/v1/thread-starts", { token: TOKEN, body: late });
      expect(JSON.parse(retried.body)).toMatchObject({ created: true });
    }).pipe(Effect.scoped),
  );

  it.effect("reads a pull request when its event is pushed, not before", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const hub = yield* EventHub;
      // The checks each `git.state` the server sent its clients showed, in order.
      const shown: Array<string | undefined> = [];
      yield* hub
        .internalEvents(
          (event): event is Extract<ServerEvent, { type: "git.state" }> =>
            event.type === "git.state",
          "acceptance",
        )
        .pipe(
          Stream.runForEach((event) => Effect.sync(() => shown.push(event.state.pr?.checks))),
          Effect.forkScoped({ startImmediately: true }),
        );
      const repo = makeRepo(tmp);
      const created = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
      });
      // A worker's thread, bound to the pull request it opened.
      yield* runtimes.updateThread(created.id, (thread) => ({
        ...thread,
        boundPr: { repo: "acme/web", number: 7, monitor: false },
      }));

      // Its checks are running on GitHub. Nothing here asks, so nothing here knows.
      yield* Effect.sleep("500 millis");
      expect(github.asked).toBe(0);
      expect(shown.filter((checks) => checks !== undefined)).toEqual([]);

      // Another repository's event reads nothing; this one's reads the checkout.
      const other = yield* call(at, "/embed/v1/repo-events", {
        token: TOKEN,
        body: { events: [{ repo: "acme/api", number: 7 }] },
      });
      expect(JSON.parse(other.body)).toEqual({ accepted: 1, checkouts: 0 });
      const opened = yield* call(at, "/embed/v1/repo-events", { token: TOKEN, body: repoEvent });
      expect(JSON.parse(opened.body)).toEqual({ accepted: 1, checkouts: 1 });
      yield* eventually(
        "the pull request shown",
        Effect.sync(() => shown.at(-1) === "pending"),
      );

      // The checks pass, and the event saying so is all that tells the server.
      github.checks = "passing";
      const asked = github.asked;
      yield* Effect.sleep("300 millis");
      expect(github.asked).toBe(asked);
      yield* call(at, "/embed/v1/repo-events", { token: TOKEN, body: repoEvent });
      yield* eventually(
        "the passing checks shown",
        Effect.sync(() => shown.at(-1) === "passing"),
      );
      expect(github.asked).toBeGreaterThan(asked);
    }).pipe(Effect.scoped),
  );

  it.effect("registers a snooze with the scheduler, which brings the thread back", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const app = yield* appClient;
      const thread = yield* runtimes.create({
        projectRoot: tmp,
        checkout: { kind: "main", path: tmp },
      });
      const key = `snooze:${thread.id}`;

      // The user snoozes it for a few seconds: the server keeps the snooze, and tells the
      // scheduler only its key and its time.
      const until = Date.now() + 2_500;
      yield* app["thread.snooze"]({ threadId: thread.id, until });
      yield* eventually(
        "the timer registered",
        Effect.sync(() => scheduler.timers.get(key) === until),
      );
      expect(scheduler.calls.every((each) => each.auth === `Bearer ${SCHEDULER_TOKEN}`)).toBe(true);
      const listed = yield* call(at, "/embed/v1/timers", { token: TOKEN, method: "GET" });
      expect(JSON.parse(listed.body)).toMatchObject({ timers: [{ key, atMs: until }] });

      // Its time comes, by the scheduler's clock, and the scheduler calls.
      yield* Effect.sleep(`${Math.max(0, until - Date.now())} millis`);
      const fired = yield* call(at, "/embed/v1/timers/fire", { token: TOKEN, body: { key } });
      expect(JSON.parse(fired.body)).toEqual({ fired: true });
      // Back and unread within moments: the wait's own fallback is half a minute away.
      const back = yield* eventually(
        "the thread back",
        Effect.map(store.getThread(thread.id), (found) =>
          found.snoozedUntil === undefined ? found : undefined,
        ),
        5_000,
      );
      expect(back.unread).toBe(true);
      // A second call for it finds nothing waiting, so the scheduler drops it.
      const again = yield* call(at, "/embed/v1/timers/fire", { token: TOKEN, body: { key } });
      expect(JSON.parse(again.body)).toEqual({ fired: false });

      // A snooze the user takes back is taken back from the scheduler too.
      yield* app["thread.snooze"]({ threadId: thread.id, until: Date.now() + 3_600_000 });
      yield* eventually(
        "the second timer registered",
        Effect.sync(() => scheduler.timers.has(key)),
      );
      yield* app["thread.snooze"]({ threadId: thread.id, until: null });
      yield* eventually(
        "the timer withdrawn",
        Effect.sync(() => !scheduler.timers.has(key)),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("tells the scheduler which pull request a wake waits on, until it is cancelled", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const runtimes = yield* ThreadRuntimes;
      const control = yield* FakeAgentControl;
      github.checks = "pending";
      const repo = makeRepo(join(tmp, "waits"));
      const thread = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
      });
      yield* call(at, "/embed/v1/thread-messages", {
        token: TOKEN,
        body: { threadId: thread.id, person: { id: "user-7" }, key: "w-1", text: "Wait for CI." },
      });
      const session = yield* control.latest(thread.id);
      const wake = (yield* session.callTool("schedule_wake", {
        note: "Take it further",
        onPr: "acme/web#7",
        on: ["merged", "checksSettled"],
      })) as { readonly id: string };
      yield* eventually(
        "the wake's fallback time registered",
        Effect.sync(() => scheduler.timers.has(`wake:${wake.id}`)),
      );
      const waits = Effect.sync(() => JSON.stringify(scheduler.waits));
      const waiting = {
        waits: [{ repo: "acme/web", number: 7, kinds: ["pull_request", "check"] }],
      };
      yield* eventually(
        "the pull request registered",
        Effect.map(waits, (told) => told === JSON.stringify(waiting)),
        12_000,
      );
      yield* session.callTool("cancel_wake", { id: wake.id });
      yield* eventually(
        "the pull request withdrawn",
        Effect.map(waits, (told) => told === JSON.stringify({ waits: [] })),
        12_000,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a thread's attachment in the object store as it is uploaded", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const app = yield* appClient;
      const thread = yield* runtimes.create({
        projectRoot: tmp,
        checkout: { kind: "main", path: tmp },
      });
      const attachment = yield* app["attachment.upload"]({
        threadId: thread.id,
        name: "notes.txt",
        mediaType: "text/plain",
        data: Buffer.from("kept outside the server").toString("base64"),
      });
      const key = `attachments/${thread.id}/${attachment.path.split(/[\\/]/).at(-1)}`;
      yield* eventually(
        "the attachment in the store",
        Effect.sync(() => bucket.objects.get(key) === "kept outside the server"),
      );
      expect(bucket.auths).toEqual(new Set([`Bearer ${STORE_TOKEN}`]));
    }).pipe(Effect.scoped),
  );

  it.effect("holds the settings it is supplied against a change from inside", () =>
    Effect.gen(function* () {
      const at = yield* port;
      const app = yield* appClient;
      expect((yield* app["settings.get"]()).logLevel).toBe("info");

      const put = yield* call(at, "/embed/v1/settings", {
        token: TOKEN,
        method: "PUT",
        body: { settings: { logLevel: "debug", notifications: { sounds: false } } },
      });
      expect(JSON.parse(put.body)).toEqual({ supplied: ["logLevel", "notifications.sounds"] });
      const now = yield* app["settings.get"]();
      expect(now.logLevel).toBe("debug");
      expect(now.notifications.sounds).toBe(false);

      // The user's own window can't change either, and is told whose they are.
      const refused = yield* Effect.flip(app["settings.set"]({ patch: { logLevel: "warn" } }));
      expect(refused).toMatchObject({
        _tag: "InvalidState",
        message: expect.stringContaining("logLevel is set by the service that runs this Gram"),
      });
      // What isn't supplied still changes, beside a supplied value repeated as it stands.
      const changed = yield* app["settings.set"]({
        patch: { notifications: { sounds: false, native: false } },
      });
      expect(changed.notifications).toMatchObject({ sounds: false, native: false });
      expect(changed.logLevel).toBe("debug");

      // The switch for all of this is never supplied.
      const flag = yield* call(at, "/embed/v1/settings", {
        token: TOKEN,
        method: "PUT",
        body: { settings: { hosting: { enabled: false } } },
      });
      expect(flag.status).toBe(400);

      // Supplying nothing gives the settings back to the user, at the values they last had.
      const cleared = yield* call(at, "/embed/v1/settings", {
        token: TOKEN,
        method: "PUT",
        body: { settings: {} },
      });
      expect(cleared.status).toBe(200);
      const read = yield* call(at, "/embed/v1/settings", { token: TOKEN, method: "GET" });
      expect(JSON.parse(read.body)).toEqual({ settings: null });
      expect((yield* app["settings.set"]({ patch: { logLevel: "info" } })).logLevel).toBe("info");
    }).pipe(Effect.scoped),
  );
});

layer(server({ embed }), { excludeTestServices: true })(
  "a server with the hosted features off",
  (it) => {
    it.effect("has no inbound paths, whatever its environment configured", () =>
      Effect.gen(function* () {
        const at = yield* port;
        const embedded = yield* call(at, "/embed/v1/repo-events", {
          token: TOKEN,
          body: repoEvent,
        });
        const unknown = yield* call(at, "/no/such/path", { token: TOKEN, body: repoEvent });
        expect(embedded).toEqual(unknown);
        expect(embedded.status).toBe(403);
        // From loopback too it is any other path: the launch cookie's, which no service has.
        const local = yield* call(at, "/embed/v1/repo-events", {
          token: TOKEN,
          body: repoEvent,
          host: `127.0.0.1:${at}`,
        });
        expect(local.status).toBe(401);
      }),
    );
  },
);
