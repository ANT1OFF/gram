import { beforeEach, describe, expect, it } from "@effect/vitest";
import {
  NOT_AS_SEEN,
  sharedAddress,
  sharedMcpServersOf,
  type AgentKind,
  type SharedMcpServer,
} from "@gram/contracts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { connectorHandlers, localAppConnectorWrites } from "../rpc/handlers/connectors.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeMemoryVault, VaultError, type KeyVault } from "../gateway/key-vault.ts";
import { CONFIRM_FIRST, makeSharedServers, VALUE_NOT_KEPT } from "./shared-servers.ts";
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
const openedWith = (agent: AgentKind = "antigravity", untrusted = false) =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const repo = mkdtempSync(join(tmpdir(), "gram-shared-values-"));
    const thread = yield* runtimes.create({
      projectRoot: repo,
      checkout: { kind: "main", path: repo, ...(untrusted ? { untrusted: true } : {}) },
      model: { agent, model: "default" },
      input: { text: "go" },
    });
    const options = yield* waitFor(
      `${agent}'s session`,
      fake.latest(thread.id).pipe(Effect.map((each) => each.options)),
    );
    return options.sharedMcpServers ?? [];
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

  it.effect("goes to no session in a folder the person doesn't trust", () =>
    Effect.gen(function* () {
      const { save, setValue } = yield* appRpcs;
      yield* save([SEARCH]);
      yield* setValue(SEARCH, "SEARCH_TOKEN", VALUE);
      expect(yield* openedWith("antigravity", true)).toEqual([]);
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

  it.effect("refuses a save whose values it can't forget, saving nothing", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const memory = makeMemoryVault();
      let failing = false;
      const vault: KeyVault = {
        ...memory,
        remove: (ref) =>
          failing ? Effect.fail(new VaultError({ message: "locked" })) : memory.remove(ref),
      };
      const values = makeSharedValueStore(vault);
      const shared = yield* makeSharedServers(makeSharedSeal(memory), values);
      yield* shared.set({ servers: [SEARCH], revision: (yield* shared.state()).revision });
      yield* shared.setValue({ server: SEARCH, name: "SEARCH_TOKEN", value: Redacted.make(VALUE) });
      failing = true;
      const refused = yield* shared
        .set({ servers: [], revision: (yield* shared.state()).revision })
        .pipe(Effect.flip);
      expect(refused.message).toBe(VALUE_NOT_KEPT);
      expect(sharedMcpServersOf((yield* store.getSettings).agents)).toEqual([SEARCH]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
