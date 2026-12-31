import { describe, expect, it } from "@effect/vitest";
import { type CheckoutRequest, HostId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  defaultMachine,
  forMachine,
  GATEWAY_STAYS_HERE,
  headlessAgentHosts,
  headlessLocal,
  headlessPlacement,
  modelsFor,
  NO_MACHINE_JOINED,
  placeRequest,
  type PlaceableMachine,
  RUNS_NOTHING_HERE,
  START_A_MACHINE,
} from "./headless.ts";
import { RoutedFor } from "./ownership.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";
import { SIGN_IN_FRESH_MS } from "./status-check.ts";
import type { WorkerHost } from "./worker-host.ts";

const machine = (
  id: string,
  fields: Partial<Omit<PlaceableMachine, "id">> = {},
): PlaceableMachine => ({
  id: HostId.make(id),
  name: id,
  confirmed: true,
  joinedAt: 1,
  ...fields,
});
const remote = (machines: ReadonlyArray<PlaceableMachine>) =>
  ({ list: () => machines }) as unknown as Pick<RemoteHostsShape, "list">;
const MODELS = [{ id: "fake-opus", displayName: "Fake Opus", supportsEffort: false }];
const CODEX_MODELS = [
  { id: "fake-codex", displayName: "Fake Codex", supportsEffort: true, isDefault: true },
];
/** A machine's Codex that is installed and signed in, listing nothing yet. */
const CODEX = {
  found: true,
  signIn: "signedIn",
  gateReady: false,
  autoReview: false,
} as const satisfies PlaceableMachine["codex"];

describe("defaultMachine", () => {
  it("picks the confirmed machine online now that joined first", () => {
    expect(
      defaultMachine([
        machine("m-late", { joinedAt: 30, onlineSince: 1 }),
        machine("m-unconfirmed", { joinedAt: 5, onlineSince: 1, confirmed: false }),
        machine("m-offline", { joinedAt: 10 }),
        machine("m-first", { joinedAt: 20, onlineSince: 9 }),
      ]),
    ).toEqual({ id: "m-first" });
  });

  it("says why there is none: nothing joined, or what has is offline", () => {
    expect(defaultMachine([])).toEqual({ error: NO_MACHINE_JOINED });
    expect(defaultMachine([machine("m-new", { confirmed: false, onlineSince: 1 })])).toEqual({
      error: NO_MACHINE_JOINED,
    });
    expect(defaultMachine([machine("m-a", { name: "build box" })])).toEqual({
      error: expect.stringMatching(/^build box is offline/),
    });
    expect(defaultMachine([machine("m-a", { name: "a" }), machine("m-b", { name: "b" })])).toEqual({
      error: expect.stringMatching(/^a, b are offline/),
    });
  });
});

describe("placeRequest", () => {
  const placement = headlessPlacement(remote([machine("m-first", { onlineSince: 1 })]));

  it.effect("puts what names no machine on the default one, and leaves what names one", () =>
    Effect.gen(function* () {
      expect(yield* placeRequest(placement, { kind: "current" })).toEqual({
        kind: "current",
        hostId: "m-first",
      });
      expect(yield* placeRequest(placement, { kind: "newWorktree", branch: "gram/x" })).toEqual({
        kind: "newWorktree",
        branch: "gram/x",
        hostId: "m-first",
      });
      const named: CheckoutRequest = {
        kind: "newWorktree",
        branch: "gram/x",
        hostId: HostId.make("m-other"),
      };
      expect(yield* placeRequest(placement, named)).toBe(named);
    }),
  );

  it.effect("refuses a worktree of this machine, and anything with no machine to take it", () =>
    Effect.gen(function* () {
      const here = yield* placeRequest(placement, {
        kind: "existingWorktree",
        path: "/work/repo",
      }).pipe(Effect.flip);
      expect(here).toMatchObject({ _tag: "InvalidState", message: RUNS_NOTHING_HERE });
      const none = yield* placeRequest(headlessPlacement(undefined), { kind: "current" }).pipe(
        Effect.flip,
      );
      expect(none).toMatchObject({ _tag: "InvalidState", message: NO_MACHINE_JOINED });
    }),
  );
});

/** The headless Codex of a Gram whose one machine, `build box`, says `codex` of its Codex. */
const codexOf = (codex: PlaceableMachine["codex"]) =>
  headlessAgentHosts(
    remote([machine("m-first", { name: "build box", onlineSince: 1, codex })]),
  ).get("codex");

describe("headlessAgentHosts", () => {
  it.effect("offers Claude Code as the default machine lists it, and opens nothing here", () =>
    Effect.gen(function* () {
      const hosts = headlessAgentHosts(
        remote([machine("m-first", { onlineSince: 1, models: MODELS })]),
      );
      const claude = yield* hosts.get("claude");
      expect(yield* claude.listModels()).toEqual(MODELS);
      const opened = yield* Effect.flip(
        Effect.scoped(claude.open({ threadId: "t-1", cwd: "/work/repo" } as never)),
      );
      expect(opened).toMatchObject({ _tag: "AgentUnavailable", message: RUNS_NOTHING_HERE });
    }),
  );

  it.effect("offers OpenCode as the default machine's own OpenCode lists it", () =>
    Effect.gen(function* () {
      const listed = [{ ...MODELS[0]!, id: "openai/gpt-synthetic", displayName: "GPT synthetic" }];
      const hosts = headlessAgentHosts(
        remote([
          machine("m-first", {
            name: "build box",
            onlineSince: 1,
            models: MODELS,
            opencode: { found: true, models: listed },
          }),
        ]),
      );
      const opencode = yield* hosts.get("opencode");
      expect(yield* opencode.listModels()).toEqual(listed);
      const opened = yield* Effect.flip(
        Effect.scoped(opencode.open({ threadId: "t-1", cwd: "/work/repo" } as never)),
      );
      expect(opened).toMatchObject({ _tag: "AgentUnavailable", message: RUNS_NOTHING_HERE });
      // A gateway profile's list stays here.
      expect(yield* Effect.flip(opencode.listModels({ profileId: "p-1" } as never))).toMatchObject({
        _tag: "AgentUnavailable",
      });
    }),
  );

  it.effect("says why OpenCode lists nothing: an older host, or none installed", () =>
    Effect.gen(function* () {
      const older = yield* headlessAgentHosts(
        remote([machine("m-first", { name: "build box", onlineSince: 1 })]),
      ).get("opencode");
      expect((yield* Effect.flip(older.listModels())).message).toContain("update it there");
      const absent = yield* headlessAgentHosts(
        remote([
          machine("m-first", { name: "build box", onlineSince: 1, opencode: { found: false } }),
        ]),
      ).get("opencode");
      expect((yield* Effect.flip(absent.listModels())).message).toBe(
        "OpenCode isn't installed on build box. Install it there, then re-check.",
      );
    }),
  );

  it.effect(
    "offers Codex as the default machine's own Codex lists it, and opens nothing here",
    () =>
      Effect.gen(function* () {
        const hosts = headlessAgentHosts(
          remote([
            machine("m-first", {
              onlineSince: 1,
              models: MODELS,
              codex: { ...CODEX, models: CODEX_MODELS, gateReady: true, autoReview: true },
            }),
          ]),
        );
        const codex = yield* hosts.get("codex");
        expect(codex.kind).toBe("codex");
        expect(yield* codex.listModels()).toEqual(CODEX_MODELS);
        // Whether it holds the gate and has its own Auto is what that machine's Codex says.
        expect(yield* codex.nativeGateReady!).toBe(true);
        expect(yield* codex.autoReviewReady!).toBe(true);
        const opened = yield* Effect.flip(
          Effect.scoped(codex.open({ threadId: "t-1", cwd: "/work/repo" } as never)),
        );
        expect(opened).toMatchObject({ _tag: "AgentUnavailable", message: RUNS_NOTHING_HERE });
        // A gateway profile's key stays here, and its sessions never go to a machine.
        expect(yield* Effect.flip(codex.listModels({ profileId: "p-1" as never }))).toMatchObject({
          message: GATEWAY_STAYS_HERE,
        });
      }),
  );

  it.effect("says why a machine lists no Codex models, and holds no gate it can't", () =>
    Effect.gen(function* () {
      const older = yield* codexOf(undefined);
      expect(yield* Effect.flip(older.listModels())).toMatchObject({
        message: expect.stringContaining("update it there"),
      });
      expect(yield* older.nativeGateReady!).toBe(false);
      expect(yield* older.autoReviewReady!).toBe(false);
      const missing = yield* codexOf({ ...CODEX, found: false });
      expect(yield* Effect.flip(missing.listModels())).toMatchObject({
        message: "Codex isn't installed on build box. Install it there, then re-check.",
      });
      const signedOut = yield* codexOf({ ...CODEX, signIn: "notSignedIn" });
      expect(yield* Effect.flip(signedOut.listModels())).toMatchObject({
        message: expect.stringContaining("Run `codex login` there"),
      });
      // An API key or a provider of the machine's own lists as a ChatGPT login does.
      const keyed = yield* codexOf({ ...CODEX, signIn: "apiKey", models: CODEX_MODELS });
      expect(yield* keyed.listModels()).toEqual(CODEX_MODELS);
    }),
  );

  it.effect("answers for the machine the work is on, not the one new work would go on", () =>
    Effect.gen(function* () {
      const hosts = headlessAgentHosts(
        remote([
          machine("m-first", { onlineSince: 1 }),
          machine("m-second", {
            joinedAt: 2,
            onlineSince: 2,
            codex: { ...CODEX, gateReady: true, models: CODEX_MODELS },
          }),
        ]),
      );
      const codex = yield* hosts.get("codex");
      expect(yield* codex.nativeGateReady!).toBe(false);
      const second = forMachine(HostId.make("m-second"));
      expect(yield* second(codex.nativeGateReady!)).toBe(true);
      expect(yield* second(codex.listModels())).toEqual(CODEX_MODELS);
    }),
  );

  it.effect("lists no models until a machine is online and has said what it offers", () =>
    Effect.gen(function* () {
      const none = yield* headlessAgentHosts(undefined).get("claude");
      expect(yield* Effect.flip(none.listModels())).toMatchObject({ message: NO_MACHINE_JOINED });
      const quiet = yield* headlessAgentHosts(
        remote([machine("m-first", { name: "build box", onlineSince: 1 })]),
      ).get("claude");
      expect(yield* Effect.flip(quiet.listModels())).toMatchObject({
        message: expect.stringContaining("build box hasn't said which models"),
      });
    }),
  );

  it.effect("asks the machines again when an agent there couldn't list its models", () =>
    Effect.gen(function* () {
      const fresh: Array<number | undefined> = [];
      const signedOut = machine("m-first", {
        name: "build box",
        onlineSince: 1,
        models: MODELS,
        claudeSignInCheckedAt: 1,
        grok: { found: true },
      });
      const hosts = headlessAgentHosts({
        list: (_access: unknown, freshMs?: number) => {
          fresh.push(freshMs);
          return [signedOut];
        },
      } as unknown as Pick<RemoteHostsShape, "list">);
      expect(yield* (yield* hosts.get("claude")).listModels()).toEqual(MODELS);
      expect(fresh).toEqual([undefined]);
      yield* Effect.flip((yield* hosts.get("grok")).listModels());
      expect(fresh).toEqual([undefined, undefined, SIGN_IN_FRESH_MS]);
    }),
  );

  it.live("waits on a machine just online for what it offers, rather than failing at once", () =>
    Effect.gen(function* () {
      let machines = [machine("m-first", { name: "build box", onlineSince: 1 })];
      let asked = 0;
      const answering = {
        list: () => machines,
        checkSignIn: () => {
          asked += 1;
          machines = [machine("m-first", { onlineSince: 1, models: MODELS })];
          return Promise.resolve(undefined);
        },
      } as unknown as Pick<RemoteHostsShape, "list" | "checkSignIn">;
      const claude = yield* headlessAgentHosts(answering).get("claude");
      expect(yield* claude.listModels()).toEqual(MODELS);
      expect(asked).toBe(1);
      // One that never answers is waited on only so long, then said not to have listed yet.
      const silent = {
        list: () => [machine("m-first", { name: "build box", onlineSince: 1 })],
        checkSignIn: () => new Promise(() => {}),
      } as unknown as Pick<RemoteHostsShape, "list" | "checkSignIn">;
      const quiet = yield* headlessAgentHosts(silent, false, 10).get("claude");
      expect(yield* Effect.flip(quiet.listModels())).toMatchObject({
        message: expect.stringContaining("build box hasn't said which models"),
      });
    }),
  );
});

const OTHER = [{ id: "fake-sonnet", displayName: "Fake Sonnet", supportsEffort: false }];
/** Ada's own machine, which a deployment started for her alone. */
const own = (fields: Partial<Omit<PlaceableMachine, "id">> = {}) =>
  machine("m-ada", { owner: "ada", onDemand: "personal", ...fields });

describe("modelsFor", () => {
  it("lists the person's own machine's models, and no one else's own machine", () => {
    const machines = [
      own({ onlineSince: 1, models: MODELS }),
      machine("m-shared", { onlineSince: 1, models: OTHER }),
    ];
    expect(modelsFor(machines, "ada", true, new Map())).toEqual({ models: MODELS });
    // Grace has no machine of her own: neither Ada's nor the shared one is hers to run on.
    expect(modelsFor(machines, "grace", true, new Map())).toEqual({ error: START_A_MACHINE });
    // Without hosts on demand, the shared machine is everyone's.
    expect(modelsFor(machines, "grace", false, new Map())).toEqual({ models: OTHER });
    // Nor is it anyone's when it is the only one.
    expect(modelsFor([own({ onlineSince: 1, models: MODELS })], "grace", true, new Map())).toEqual({
      error: START_A_MACHINE,
    });
  });

  it("keeps the list a person's own machine last reported while it is stopped or starting", () => {
    const remembered = new Map();
    expect(modelsFor([own({ onlineSince: 1, models: MODELS })], "ada", true, remembered)).toEqual({
      models: MODELS,
    });
    expect(modelsFor([own()], "ada", true, remembered)).toEqual({ models: MODELS });
    expect(modelsFor([own({ onlineSince: 2 })], "ada", true, remembered)).toEqual({
      models: MODELS,
    });
    // Before it ever reported, the person is told to start one.
    expect(modelsFor([own()], "ada", true, new Map())).toEqual({ error: START_A_MACHINE });
    expect(modelsFor([own({ onlineSince: 2, name: "ada's" })], "ada", true, new Map())).toEqual({
      error: expect.stringContaining("ada's hasn't said which models"),
    });
  });

  it("falls through to the shared machine while the person's own has not reported (R5)", () => {
    const shared = machine("m-shared", { onlineSince: 1, models: OTHER });
    // Online, confirmed, theirs, and silent so far; nothing remembered.
    expect(modelsFor([own({ onlineSince: 2 }), shared], "ada", true, new Map())).toEqual({
      models: OTHER,
    });
    // A remembered list still comes before the shared machine's: the order holds.
    const remembered = new Map([["ada", MODELS]]);
    expect(modelsFor([own({ onlineSince: 2 }), shared], "ada", true, remembered)).toEqual({
      models: MODELS,
    });
    // With nothing anywhere, the reason names the person's own machine.
    expect(
      modelsFor(
        [own({ onlineSince: 2, name: "ada's" }), machine("m-quiet", { onlineSince: 1 })],
        "ada",
        true,
        new Map(),
      ),
    ).toEqual({ error: expect.stringContaining("ada's hasn't said which models") });
  });

  it("reads each agent's own list: a person's own machine's Codex, never its Claude Code's", () => {
    const machines = [
      own({ onlineSince: 1, models: MODELS, codex: { ...CODEX, models: CODEX_MODELS } }),
      machine("m-shared", { onlineSince: 1, models: OTHER }),
    ];
    expect(modelsFor(machines, "ada", true, new Map(), "codex")).toEqual({ models: CODEX_MODELS });
    expect(modelsFor(machines, "ada", true, new Map(), "claude")).toEqual({ models: MODELS });
    // The shared machine runs no Codex: nobody in particular is told why, about it.
    expect(modelsFor(machines, undefined, true, new Map(), "codex")).toEqual({
      error: expect.stringContaining("m-shared hasn't said which models its Codex offers"),
    });
  });

  it("is the default machine's list for nobody in particular", () => {
    const machines = [
      own({ onlineSince: 1, models: MODELS }),
      machine("m-shared", { onlineSince: 1, models: OTHER }),
    ];
    expect(modelsFor(machines, undefined, true, new Map())).toEqual({ models: OTHER });
    expect(
      modelsFor([own({ onlineSince: 1, models: MODELS })], undefined, true, new Map()),
    ).toEqual({
      error: NO_MACHINE_JOINED,
    });
  });
});

describe("headlessAgentHosts for a person", () => {
  it.effect("lists the calling person's own machine's models", () =>
    Effect.gen(function* () {
      const claude = yield* headlessAgentHosts(
        remote([
          machine("m-ada", { owner: "ada", onDemand: "personal", onlineSince: 1, models: MODELS }),
        ]),
        true,
      ).get("claude");
      expect(
        yield* claude.listModels().pipe(Effect.provideService(RoutedFor, { person: "ada" })),
      ).toEqual(MODELS);
      expect(
        yield* Effect.flip(
          claude.listModels().pipe(Effect.provideService(RoutedFor, { person: "grace" })),
        ),
      ).toMatchObject({ _tag: "AgentUnavailable", message: START_A_MACHINE });
    }),
  );
});

describe("headlessLocal", () => {
  it.effect("refuses what would start something on this machine and keeps what only reads", () =>
    Effect.gen(function* () {
      const reads = { present: () => Effect.succeed(true) };
      const local = headlessLocal({
        checkouts: {
          ...reads,
          prepare: () => Effect.die("made a checkout here"),
          restore: () => Effect.die("restored a checkout here"),
        },
        worktrees: {
          list: () => Effect.succeed([]),
          create: () => Effect.die("made a worktree here"),
          restore: () => Effect.die("restored a worktree here"),
        },
        terminals: { list: () => Effect.succeed([]), open: () => Effect.die("opened a shell") },
      } as unknown as WorkerHost);
      for (const refused of [
        local.checkouts.prepare({ kind: "current" }, [], "/work/repo"),
        local.terminals.open({ cols: 80, rows: 24 }),
        local.worktrees.create({} as never),
      ] as ReadonlyArray<Effect.Effect<unknown, { readonly message: string }, never>>)
        expect(yield* Effect.flip(refused)).toMatchObject({ message: RUNS_NOTHING_HERE });
      expect(yield* local.checkouts.present("/work/repo")).toBe(true);
    }),
  );
});
