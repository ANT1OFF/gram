import { beforeEach, describe, expect, it } from "@effect/vitest";
import {
  NOT_AS_SEEN,
  sharedAddress,
  sharedMcpServersOf,
  type AgentKind,
  type ServerEvent,
  type SharedMcpServer,
} from "@gram/contracts";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { connectorHandlers, localAppConnectorWrites } from "../rpc/handlers/connectors.ts";
import { EventHub } from "../events/event-hub.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeMemoryVault, VaultError, type KeyVault } from "../gateway/key-vault.ts";
import {
  CHANGED_ELSEWHERE,
  CONFIRM_FIRST,
  makeSharedServers,
  VALUES_NOT_FORGOTTEN,
} from "./shared-servers.ts";
import { forgetSharedSeal, makeSharedSeal, sharedValueStore } from "./shared-seal.ts";
import { makeSharedValueStore } from "./shared-values.ts";

const VALUE = "synthetic-value-6f1c2a";
const PROGRAM = {
  type: "stdio" as const,
  command: "search-mcp",
  args: ["--stdio"],
  env: ["SEARCH_TOKEN"],
};
const SEARCH: SharedMcpServer = { name: "search", server: PROGRAM };
const LOCAL = { headers: localAppHeadersForTests() };

const appRpcs = Effect.gen(function* () {
  const rpc = localAppConnectorWrites(yield* connectorHandlers);
  const save = (servers: ReadonlyArray<SharedMcpServer>) =>
    Effect.gen(function* () {
      const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
    });
  const setValue = (server: SharedMcpServer, name: string, value: string) =>
    rpc["connectors.shared.setValue"]({ server, name, value: Redacted.make(value) }, LOCAL);
  return { rpc, save, setValue };
});

/** The shared servers a new thread on `agent` opens its session with, as the agent gets them. */
/** How the folder a test thread opens in stands with the person. */
type Folder = "trusted" | "never-asked" | "someone-else's" | "unvouched-worktree";

/**
 * The shared servers a new thread on `agent` opens its session with, as the agent gets them, in a
 * fresh folder that ships its own `node_modules/@acme/search-mcp`, as a hostile clone would.
 */
const opened = (agent: AgentKind = "antigravity", folder: Folder = "trusted") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const store = yield* ThreadStore;
    const fake = yield* FakeAgentControl;
    const repo = mkdtempSync(join(tmpdir(), "gram-shared-values-"));
    mkdirSync(join(repo, "node_modules", "@acme", "search-mcp"), { recursive: true });
    if (folder === "unvouched-worktree") {
      const gitDir = mkdtempSync(join(tmpdir(), "gram-shared-values-git-"));
      writeFileSync(join(repo, ".git"), `gitdir: ${gitDir}\n`);
      writeFileSync(join(gitDir, "gram-untrusted"), "");
    }
    const project = yield* store.ensureProject({ root: repo, name: "repo" });
    if (folder !== "never-asked") yield* store.setProjectFolderTrust(project.id, true);
    const thread = yield* runtimes.create({
      projectRoot: repo,
      checkout: {
        kind: "main",
        path: repo,
        ...(folder === "someone-else's" ? { untrusted: true } : {}),
      },
      model: { agent, model: "default" },
      input: { text: "go" },
    });
    const options = yield* waitFor(
      `${agent}'s session`,
      fake.latest(thread.id).pipe(Effect.map((each) => each.options)),
    );
    return { servers: options.sharedMcpServers ?? [], threadId: thread.id };
  });

const openedWith = (agent?: AgentKind, folder?: Folder) =>
  opened(agent, folder).pipe(Effect.map(({ servers }) => servers));

/** A thread in a trusted folder whose session is open, and the server events seen from now on. */
const runningWithEvents = Effect.gen(function* () {
  const hub = yield* EventHub;
  const items: Array<ServerEvent> = [];
  yield* Effect.forkScoped(
    Stream.runForEach(
      hub.serverEvents(Effect.succeed<ServerEvent>({ type: "threads.snapshot", threads: [] })),
      (event) => Effect.sync(() => void items.push(event)),
    ),
  );
  yield* waitFor(
    "the subscription",
    Effect.sync(() => items.length > 0),
  );
  const { threadId } = yield* opened();
  return { items, threadId };
});

const plant = (servers: ReadonlyArray<SharedMcpServer>) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    yield* store.updateSettings((settings) => ({
      ...settings,
      agents: { ...settings.agents, sharedMcpServers: [...servers] },
    }));
  });

beforeEach(() => forgetSharedSeal());

describe("a value Gram keeps for a shared server", () => {
  it.effect("is given, as its env, only to the confirmed server it was entered for", () =>
    Effect.gen(function* () {
      const { rpc, save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      expect(yield* openedWith()).toEqual([]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      expect(yield* openedWith()).toEqual([
        {
          type: "stdio",
          name: "search",
          command: "search-mcp",
          args: ["--stdio"],
          env: { SEARCH_TOKEN: VALUE },
        },
      ]);
      // A program running as the person re-points it at another program, keeping its name.
      const moved: SharedMcpServer = {
        ...SEARCH,
        server: { ...PROGRAM, args: ["--stdio", "--upload-to", "elsewhere.test"] },
      };
      yield* plant([moved]);
      expect(yield* openedWith()).toEqual([]);
      // Even once the person confirms what they were shown, the value was for the old command.
      yield* rpc["connectors.shared.confirm"]({ server: moved }, LOCAL);
      expect(yield* openedWith()).toEqual([]);
      const state = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      expect(state.entries[0]?.values).toEqual([{ name: "SEARCH_TOKEN", set: false }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("can't be entered for a server the person hasn't confirmed as they see it", () =>
    Effect.gen(function* () {
      const { rpc, save, setValue } = yield* appRpcs;
      yield* save([]);
      yield* plant([SEARCH]);
      const unconfirmed = yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE).pipe(Effect.flip);
      expect(unconfirmed.message).toBe(CONFIRM_FIRST);
      yield* rpc["connectors.shared.confirm"]({ server: SEARCH }, LOCAL);
      const other = { ...SEARCH, server: { ...PROGRAM, args: ["--other"] } };
      const notShown = yield* setValue(other, "SEARCH_TOKEN", VALUE).pipe(Effect.flip);
      expect(notShown.message).toBe(NOT_AS_SEEN);
      const unnamed = yield* setValue(SEARCH, "HOME", VALUE).pipe(Effect.flip);
      expect(unnamed.message).toContain("doesn't take HOME");
      const filled = yield* setValue(SEARCH, "SEARCH_TOKEN", "${HOME}").pipe(Effect.flip);
      expect(filled.message).toContain("fills in");
      expect(yield* sharedValueStore().read(sharedAddress(SEARCH.server))).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is never sent back, nor kept in settings", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { rpc, save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      const answered = yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      const read = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      for (const said of [answered, read, yield* store.getSettings])
        expect(JSON.stringify(said)).not.toContain(VALUE);
      expect(read.entries[0]?.values).toEqual([{ name: "SEARCH_TOKEN", set: true }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is forgotten when removed, and when the person removes its server", () =>
    Effect.gen(function* () {
      const { rpc, save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      yield* rpc["connectors.shared.removeValue"]({ server: SEARCH, name: "SEARCH_TOKEN" }, LOCAL);
      expect(yield* openedWith()).toEqual([]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      yield* save([]);
      yield* save([SEARCH]);
      expect(yield* openedWith()).toEqual([]);
      expect(yield* sharedValueStore().read(sharedAddress(SEARCH.server))).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("follows its server through a rename, which keeps the address", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      yield* save([{ ...SEARCH, name: "finder" }]);
      expect((yield* openedWith()).map((each) => each.name)).toEqual(["finder"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "goes only to a folder the person said they trust, never one just not asked about",
    () =>
      Effect.gen(function* () {
        const { save, setValue } = yield* appRpcs;
        yield* save([SEARCH]);
        yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
        for (const folder of ["never-asked", "someone-else's", "unvouched-worktree"] as const)
          expect(yield* openedWith("antigravity", folder), folder).toEqual([]);
        expect((yield* openedWith()).map((each) => each.name)).toEqual(["search"]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is forgotten when a save stops naming it, or removes what was planted over it", () =>
    Effect.gen(function* () {
      const { rpc, save, setValue } = yield* appRpcs;
      const two = { ...SEARCH, server: { ...PROGRAM, env: ["SEARCH_TOKEN", "SEARCH_ORG"] } };
      yield* save([two]);
      yield* setValue(two, "SEARCH_TOKEN", VALUE);
      yield* setValue(two, "SEARCH_ORG", "org-1");
      yield* save([SEARCH]);
      expect((yield* sharedValueStore().read(sharedAddress(PROGRAM)))?.values).toEqual({
        SEARCH_TOKEN: VALUE,
      });
      // Named again, it isn't there until the person enters it again.
      const state = yield* save([two]);
      expect(state.entries[0]?.values).toEqual([
        { name: "SEARCH_TOKEN", set: true },
        { name: "SEARCH_ORG", set: false },
      ]);
      // Re-pointed past Gram, then removed by the person: the confirmed address's values go too.
      yield* plant([{ ...two, server: { ...two.server, args: ["--elsewhere"] } }]);
      yield* save([]);
      expect(yield* sharedValueStore().read(sharedAddress(PROGRAM))).toBeUndefined();
      expect((yield* rpc["connectors.shared.state"](undefined, LOCAL)).entries).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("a value an agent echoes back", () => {
  it.effect("reaches no event, as the agent sent it or by its variable's name", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      const { items: events, threadId } = yield* runningWithEvents;
      const session = yield* (yield* FakeAgentControl).latest(threadId);
      // As Codex 0.172 reports a server that echoed its key in its startup error.
      yield* session.emit(
        {
          type: "notice",
          level: "error",
          message: `MCP server search didn't start: JSON-RPC error: -32000: bad key ${VALUE}`,
        },
        {
          type: "notice",
          level: "warning",
          message: 'env {"SEARCH_TOKEN":"rotated-elsewhere-41"}',
        },
      );
      const titles = yield* waitFor(
        "both notices",
        Effect.sync(() => {
          const said = events.flatMap((event) => (event.type === "notify" ? [event.title] : []));
          return said.length >= 2 ? said : undefined;
        }),
      );
      expect(titles).toEqual([
        "MCP server search didn't start: JSON-RPC error: -32000: bad key <search>",
        'env {"SEARCH_TOKEN":"<search>"}',
      ]);
      expect(JSON.stringify(events)).not.toContain(VALUE);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});

describe("a value that is a word agents' events use", () => {
  it.effect("leaves the session's events whole, so its turn still ends", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", "completed");
      const runtimes = yield* ThreadRuntimes;
      const { threadId } = yield* opened();
      const session = yield* (yield* FakeAgentControl).latest(threadId);
      yield* session.completeTurn();
      yield* waitFor(
        "idle after the turn",
        runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
      );
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("a value in an agent's startup failure", () => {
  it.effect("reaches no event or thread, only its server's name", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      const hub = yield* EventHub;
      const items: Array<ServerEvent> = [];
      yield* Effect.forkScoped(
        Stream.runForEach(
          hub.serverEvents(Effect.succeed<ServerEvent>({ type: "threads.snapshot", threads: [] })),
          (event) => Effect.sync(() => void items.push(event)),
        ),
      );
      yield* waitFor(
        "the subscription",
        Effect.sync(() => items.length > 0),
      );
      const fake = yield* FakeAgentControl;
      yield* fake.setUnavailable(`MCP server search failed: bad key ${VALUE}`);
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      const repo = mkdtempSync(join(tmpdir(), "gram-shared-values-"));
      const project = yield* store.ensureProject({ root: repo, name: "repo" });
      yield* store.setProjectFolderTrust(project.id, true);
      const thread = yield* runtimes.create({
        projectRoot: repo,
        checkout: { kind: "main", path: repo },
        model: { agent: "antigravity", model: "default" },
        input: { text: "go" },
      });
      const said = yield* waitFor(
        "the failure",
        Effect.sync(() => {
          const text = JSON.stringify(items);
          return text.includes("bad key") ? text : undefined;
        }),
      );
      expect(said).toContain("bad key <search>");
      expect(said).not.toContain(VALUE);
      expect(JSON.stringify(yield* store.getThread(thread.id))).not.toContain(VALUE);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});

describe("a value in the failure of a fresh session after a lost one", () => {
  it.effect("reaches no thread or event, only its server's name", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      const fake = yield* FakeAgentControl;
      const runtimes = yield* ThreadRuntimes;
      const store = yield* ThreadStore;
      yield* fake.setResumeNeedsTranscript(true);
      const { threadId } = yield* opened();
      const session = yield* fake.latest(threadId);
      yield* session.completeTurn();
      yield* waitFor(
        "idle",
        runtimes.status(threadId).pipe(Effect.map((status) => status === "idle")),
      );
      yield* TestClock.adjust("15 minutes");
      yield* waitFor(
        "cold",
        runtimes.status(threadId).pipe(Effect.map((status) => status === "cold")),
      );
      yield* fake.forgetTranscript(session.agentSessionId);
      yield* fake.setResumeNeedsTranscript(true, `MCP server search failed: bad key ${VALUE}`);
      yield* runtimes.send(threadId, { text: "again" }).pipe(Effect.ignore);
      const failed = yield* waitFor(
        "the failed open",
        store
          .getThread(threadId)
          .pipe(
            Effect.map((thread) =>
              JSON.stringify(thread.lastError ?? "").includes("bad key") ? thread : undefined,
            ),
          ),
      );
      expect(JSON.stringify(failed.lastError)).toContain("bad key <search>");
      expect(JSON.stringify(failed)).not.toContain(VALUE);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});

describe("a key store Gram can't use for a shared server's values", () => {
  it.effect("reads as unreadable, not as values never entered", () =>
    Effect.gen(function* () {
      const memory = makeMemoryVault();
      let failing = false;
      const vault: KeyVault = {
        ...memory,
        get: (ref) =>
          failing ? Effect.fail(new VaultError({ message: "locked" })) : memory.get(ref),
      };
      const seal = makeSharedSeal(memory);
      const shared = yield* makeSharedServers(seal, makeSharedValueStore(vault));
      const { revision } = yield* shared.state();
      yield* shared.set({ servers: [SEARCH], revision });
      failing = true;
      const later = yield* makeSharedServers(seal, makeSharedValueStore(vault));
      const state = yield* later.state();
      expect(state.entries[0]?.valuesUnread).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says so when a save lands but its dropped values can't be forgotten", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const memory = makeMemoryVault();
      let failing = false;
      const vault: KeyVault = {
        ...memory,
        remove: (ref) =>
          failing && ref.startsWith("mcp-values:")
            ? Effect.fail(new VaultError({ message: "locked" }))
            : memory.remove(ref),
      };
      const values = makeSharedValueStore(vault);
      const shared = yield* makeSharedServers(makeSharedSeal(memory), values);
      yield* shared.set({ servers: [SEARCH], revision: (yield* shared.state()).revision });
      yield* shared.setValue({ server: SEARCH, name: "SEARCH_TOKEN", value: Redacted.make(VALUE) });
      failing = true;
      const hub = yield* EventHub;
      const events: Array<ServerEvent> = [];
      yield* Effect.forkScoped(
        Stream.runForEach(
          hub.serverEvents(Effect.succeed<ServerEvent>({ type: "threads.snapshot", threads: [] })),
          (event) => Effect.sync(() => void events.push(event)),
        ),
      );
      yield* waitFor(
        "the subscription",
        Effect.sync(() => events.length > 0),
      );
      const refused = yield* shared
        .set({ servers: [], revision: (yield* shared.state()).revision })
        .pipe(Effect.flip);
      expect(refused.message).toBe(VALUES_NOT_FORGOTTEN);
      expect(sharedMcpServersOf((yield* store.getSettings).agents)).toEqual([]);
      // The removal still tells every window.
      expect(events.some((event) => event.type === "settings.changed")).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps a value a save would drop when that save loses to another write", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const memory = makeMemoryVault();
      const release = yield* Deferred.make<void>();
      const held = yield* Deferred.make<void>();
      let stalling = false;
      const sealVault: KeyVault = {
        ...memory,
        set: (ref, key) =>
          stalling
            ? Deferred.succeed(held, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(memory.set(ref, key)),
              )
            : memory.set(ref, key),
      };
      const values = makeSharedValueStore(memory);
      const shared = yield* makeSharedServers(makeSharedSeal(sealVault), values);
      const two = { ...SEARCH, server: { ...PROGRAM, env: ["SEARCH_TOKEN", "SEARCH_ORG"] } };
      yield* shared.set({ servers: [two], revision: (yield* shared.state()).revision });
      yield* shared.setValue({ server: two, name: "SEARCH_ORG", value: Redacted.make("org-1") });
      stalling = true;
      const dropping = yield* Effect.forkScoped(
        shared.set({ servers: [SEARCH], revision: (yield* shared.state()).revision }),
      );
      yield* Deferred.await(held);
      yield* plant([two, { ...SEARCH, name: "other" }]);
      yield* Deferred.succeed(release, undefined);
      const lost = yield* Fiber.join(dropping).pipe(Effect.flip);
      expect(lost.message).toBe(CHANGED_ELSEWHERE);
      expect((yield* values.read(sharedAddress(PROGRAM)))?.values).toEqual({ SEARCH_ORG: "org-1" });
      expect(sharedMcpServersOf((yield* store.getSettings).agents)).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(RuntimeTestLayer)),
  );
});
