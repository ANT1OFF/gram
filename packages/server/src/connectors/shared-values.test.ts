import { beforeEach, describe, expect, it } from "@effect/vitest";
import { NOT_AS_SEEN, sharedAddress, type AgentKind, type SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { connectorHandlers, localAppConnectorWrites } from "../rpc/handlers/connectors.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { forgetSharedSeal, sharedValueStore } from "./shared-seal.ts";
import { CONFIRM_FIRST } from "./shared-servers.ts";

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
const openedWith = (agent: AgentKind = "antigravity") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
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
});
