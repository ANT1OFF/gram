import { describe, expect, it } from "@effect/vitest";
import type { AgentHost } from "@gram/agents";
import {
  AgentUnavailable,
  DEFAULT_CHARTER,
  HostId,
  machineProjectRoot,
  type SubscriptionLimitReport,
  type ThreadId,
  type WorkspaceId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { EventHub } from "../events/event-hub.ts";
import { AppActivity } from "../git/activity.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { UsageLimitReadings } from "./limit-readings.ts";
import {
  ANTIGRAVITY_LIMIT_POLL_MS,
  LIMIT_POLL_MS,
  LIMIT_WAIT_POLL_MS,
  UsageLimitPoller,
} from "./limit-poller.ts";

const report = (
  window: "five_hour" | "seven_day",
  utilization: number,
): SubscriptionLimitReport => ({
  window,
  utilization,
  status: "allowed",
  resetsAt: 10 * 24 * 3600000,
});
const withPoller = <A, E>(
  hosts: ReadonlyArray<AgentHost>,
  body: Effect.Effect<A, E, UsageLimitPoller | UsageLimitReadings>,
) =>
  body.pipe(
    Effect.provide(
      UsageLimitPoller.layer.pipe(
        Layer.provideMerge(UsageLimitReadings.layer),
        Layer.provideMerge(EventHub.layer),
        Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
        Layer.provide(Layer.succeed(AgentHosts)(AgentHosts.fromHosts(hosts))),
      ),
    ),
    Effect.scoped,
  );

// Only the explicit metadata port is exercised. No native host or ambient auth can be reached.
const host = (
  kind: "claude" | "codex" | "antigravity",
  readSubscriptionLimits: NonNullable<AgentHost["readSubscriptionLimits"]>,
): AgentHost => ({ kind, readSubscriptionLimits }) as AgentHost;

describe("subscription limit polling", () => {
  it.effect(
    "polls setup-token subscriptions without identity metadata under one stable machine scope",
    () => {
      let calls = 0;
      const anonymous = {
        ...host(
          "claude",
          Effect.sync(() => {
            calls++;
            return [report("seven_day", 0.24)];
          }),
        ),
        readAccountScope: Effect.succeed(undefined),
      };
      return withPoller(
        [anonymous],
        Effect.gen(function* () {
          const readings = yield* UsageLimitReadings;
          const poller = yield* UsageLimitPoller;
          yield* poller.refresh;
          const first = yield* readings.current;
          expect(first).toMatchObject([
            { utilization: 0.24, accountScope: readings.scopeFor!("local", "unknown") },
          ]);
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(2);
          expect((yield* readings.current)[0]?.accountScope).toBe(first[0]?.accountScope);
        }),
      );
    },
  );

  it.effect(
    "retains the selected account readings without a usage query when the identity probe fails",
    () => {
      let failing = false;
      let calls = 0;
      const own = {
        ...host(
          "claude",
          Effect.sync(() => {
            calls++;
            return [report("seven_day", 1)];
          }),
        ),
        readAccountScope: Effect.suspend(() =>
          failing
            ? Effect.fail(
                new AgentUnavailable({
                  agent: "claude",
                  reason: "auth-status-failed",
                  message: "synthetic timeout",
                }),
              )
            : Effect.succeed("account-a"),
        ),
      };
      return withPoller(
        [own],
        Effect.gen(function* () {
          const readings = yield* UsageLimitReadings;
          const poller = yield* UsageLimitPoller;
          yield* poller.refresh;
          const first = yield* readings.current;
          failing = true;
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(1);
          expect(yield* readings.current).toEqual(first);
        }),
      );
    },
  );
  it.effect(
    "discards metadata read across a login switch instead of attributing it to either account",
    () => {
      let login = "account-a";
      const changing = {
        ...host(
          "claude",
          Effect.sync(() => {
            login = "account-b";
            return [report("seven_day", 1)];
          }),
        ),
        readAccountScope: Effect.sync(() => login),
      };
      return withPoller(
        [changing],
        Effect.gen(function* () {
          yield* (yield* UsageLimitPoller).refresh;
          expect(yield* (yield* UsageLimitReadings).all!).toEqual([]);
        }),
      );
    },
  );
  it.effect("starts no CLI while no window shows, and reads afresh as one comes back", () =>
    Effect.gen(function* () {
      let calls = 0;
      yield* Effect.gen(function* () {
        const activity = yield* AppActivity;
        yield* Effect.yieldNow;
        expect(calls).toBe(1);
        yield* activity.setWindows([{ visible: false, focused: false }]);
        // Ten minutes hidden: ten CLI starts at the minute cadence before, none now.
        yield* TestClock.adjust(10 * LIMIT_POLL_MS);
        expect(calls).toBe(1);
        yield* activity.setWindows([{ visible: true, focused: true }]);
        yield* Effect.yieldNow;
        expect(calls).toBe(2);
        yield* TestClock.adjust(LIMIT_POLL_MS);
        expect(calls).toBe(3);
      }).pipe(
        Effect.provide(
          UsageLimitPoller.layer.pipe(
            Layer.provideMerge(UsageLimitReadings.layer),
            Layer.provideMerge(EventHub.layer),
            Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
            Layer.provideMerge(AppActivity.layer),
            Layer.provide(
              Layer.succeed(AgentHosts)(
                AgentHosts.fromHosts([
                  host(
                    "claude",
                    Effect.sync(() => {
                      calls++;
                      return [report("five_hour", 0.44)];
                    }),
                  ),
                ]),
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("reads limits a thread waits on while no window shows", () =>
    Effect.gen(function* () {
      let calls = 0;
      yield* Effect.gen(function* () {
        const activity = yield* AppActivity;
        const store = yield* ThreadStore;
        yield* Effect.yieldNow;
        yield* activity.setWindows([{ visible: false, focused: false }]);
        yield* TestClock.adjust(LIMIT_WAIT_POLL_MS);
        // Nothing waits on a limit: no window, no CLI start.
        expect(calls).toBe(1);
        const { project } = yield* store.registerProject({ root: "/work/repo", name: "repo" });
        yield* store.insertThread({
          id: "waiting" as ThreadId,
          projectId: project.id,
          title: "waiting",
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
          limitWait: {
            kind: "limit",
            account: "claude/",
            resetsAt: 4 * 3600000,
            resumeAt: 4 * 3600000 + 20_000,
            since: 0,
            attempt: 0,
          },
        });
        // Before: none until a window came back, so the wait held past the limit's lifting.
        yield* TestClock.adjust(LIMIT_WAIT_POLL_MS);
        expect(calls).toBe(2);
      }).pipe(
        Effect.provide(
          UsageLimitPoller.layer.pipe(
            Layer.provideMerge(UsageLimitReadings.layer),
            Layer.provideMerge(EventHub.layer),
            Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
            Layer.provideMerge(AppActivity.layer),
            Layer.provide(
              Layer.succeed(AgentHosts)(
                AgentHosts.fromHosts([
                  host(
                    "claude",
                    Effect.sync(() => {
                      calls++;
                      return [report("five_hour", 0)];
                    }),
                  ),
                ]),
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("populates both providers and windows at startup, then refreshes while idle", () =>
    Effect.gen(function* () {
      let calls = 0;
      yield* withPoller(
        [
          host(
            "claude",
            Effect.sync(() => {
              calls++;
              return [report("five_hour", 0.44), report("seven_day", 0.96)];
            }),
          ),
          host("codex", Effect.succeed([report("five_hour", 0), report("seven_day", 1)])),
        ],
        Effect.gen(function* () {
          const poller = yield* UsageLimitPoller,
            readings = yield* UsageLimitReadings;
          yield* poller.refresh;
          expect(
            (yield* readings.current).map((x) => [x.agent, x.window, x.utilization]).toSorted(),
          ).toEqual([
            ["claude", "five_hour", 0.44],
            ["claude", "seven_day", 0.96],
            ["codex", "five_hour", 0],
            ["codex", "seven_day", 1],
          ]);
          yield* poller.refresh;
          expect(calls).toBe(1);
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(2);
        }),
      );
    }),
  );
  it.effect(
    "clears signed-out or missing windows, preserves gateways and keeps transient failures aged",
    () =>
      Effect.gen(function* () {
        let signedOut = false,
          transient = false;
        yield* withPoller(
          [
            host(
              "claude",
              Effect.suspend(() =>
                signedOut
                  ? Effect.fail(
                      new AgentUnavailable({
                        agent: "claude",
                        reason: "not-logged-in",
                        message: "synthetic signed out",
                      }),
                    )
                  : Effect.succeed([report("five_hour", 0.44)]),
              ),
            ),
            host(
              "codex",
              Effect.suspend(() =>
                transient
                  ? Effect.fail(
                      new AgentUnavailable({
                        agent: "codex",
                        message: "synthetic network failure",
                      }),
                    )
                  : Effect.succeed([report("seven_day", 1)]),
              ),
            ),
          ],
          Effect.gen(function* () {
            const poller = yield* UsageLimitPoller,
              readings = yield* UsageLimitReadings;
            yield* poller.refresh;
            yield* readings.record({
              type: "usageLimit",
              agent: "claude",
              profileId: "gateway",
              gateway: true,
              threadId: "synthetic" as ThreadId,
              ...report("five_hour", 0.8),
            });
            const codexBefore = (yield* readings.current).find((x) => x.agent === "codex");
            signedOut = true;
            transient = true;
            yield* TestClock.adjust(LIMIT_POLL_MS);
            yield* poller.refresh;
            expect(yield* readings.current).toEqual(
              expect.arrayContaining([
                codexBefore,
                expect.objectContaining({
                  agent: "claude",
                  profileId: "gateway",
                  utilization: 0.8,
                }),
              ]),
            );
            expect(
              (yield* readings.current).some(
                (x) => x.agent === "claude" && x.profileId === undefined,
              ),
            ).toBe(false);
            transient = false;
            yield* readings.replaceSubscription("codex", [], yield* readings.current);
            expect((yield* readings.current).some((x) => x.agent === "codex")).toBe(false);
          }),
        );
      }),
  );

  it.effect(
    "does not poll Antigravity until it is in use, preserves readings on invalid/transient read, throttles, and clears on sign-out",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        let mode: "ok" | "invalid" | "signedOut" = "ok";
        yield* Effect.gen(function* () {
          const poller = yield* UsageLimitPoller;
          const readings = yield* UsageLimitReadings;
          const store = yield* ThreadStore;
          // No Antigravity thread, default model, or local workspace worker model: never polled.
          yield* poller.refresh;
          expect(calls).toBe(0);
          const { project } = yield* store.registerProject({ root: "/work/repo", name: "repo" });
          yield* store.insertThread({
            id: "agy-1" as ThreadId,
            projectId: project.id,
            title: "Gemini thread",
            userNamed: false,
            model: { agent: "antigravity", model: "gemini-4-neon" },
            mode: "default",
            checkout: { kind: "main", path: "/work/repo" },
            labels: [],
            pinned: false,
            parked: false,
            unread: false,
            createdAt: 1,
            lastActivityAt: 1,
          });
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(1);
          const healthy = yield* readings.current;
          expect(healthy.map((x) => [x.agent, x.window, x.utilization]).toSorted()).toEqual([
            ["antigravity", "five_hour", 0.25],
            ["antigravity", "seven_day", 0.1],
          ]);
          // Throttled under ANTIGRAVITY_LIMIT_POLL_MS.
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(1);
          // A malformed/invalid read fails with startup-failed and preserves healthy readings.
          mode = "invalid";
          yield* TestClock.adjust(ANTIGRAVITY_LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(2);
          expect(yield* readings.current).toEqual(healthy);
          // Once signed out, its readings are cleared.
          mode = "signedOut";
          yield* TestClock.adjust(ANTIGRAVITY_LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(3);
          expect((yield* readings.current).some((x) => x.agent === "antigravity")).toBe(false);
        }).pipe(
          Effect.provide(
            UsageLimitPoller.layer.pipe(
              Layer.provideMerge(UsageLimitReadings.layer),
              Layer.provideMerge(EventHub.layer),
              Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
              Layer.provide(
                Layer.succeed(AgentHosts)(
                  AgentHosts.fromHosts([
                    host(
                      "antigravity",
                      Effect.suspend(() => {
                        calls++;
                        if (mode === "invalid") {
                          return Effect.fail(
                            new AgentUnavailable({
                              agent: "antigravity",
                              reason: "startup-failed",
                              message: "synthetic malformed output",
                            }),
                          );
                        }
                        if (mode === "signedOut") {
                          return Effect.fail(
                            new AgentUnavailable({
                              agent: "antigravity",
                              reason: "not-logged-in",
                              message: "synthetic signed out",
                            }),
                          );
                        }
                        return Effect.succeed([
                          { ...report("five_hour", 0.25), quota: "gemini", scope: "models" },
                          { ...report("seven_day", 0.1), quota: "gemini", scope: "models" },
                        ]);
                      }),
                    ),
                  ]),
                ),
              ),
            ),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect(
    "does not poll local Antigravity for remote threads, pending placement, remote workspaces, or after local removal",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const remoteHost = HostId.make("remote-host-1");
        yield* Effect.gen(function* () {
          const poller = yield* UsageLimitPoller;
          const readings = yield* UsageLimitReadings;
          const store = yield* ThreadStore;
          const { project: localProject } = yield* store.registerProject({
            root: "/work/repo",
            name: "repo",
          });
          const { project: remoteProject } = yield* store.registerProject({
            root: machineProjectRoot(remoteHost),
            name: "remote",
          });
          // Remote checkout thread: must not start local CLI polling.
          yield* store.insertThread({
            id: "agy-remote" as ThreadId,
            projectId: remoteProject.id,
            title: "Remote Gemini thread",
            userNamed: false,
            model: { agent: "antigravity", model: "gemini-4-neon" },
            mode: "default",
            checkout: { kind: "main", path: "/remote/repo", hostId: remoteHost },
            labels: [],
            pinned: false,
            parked: false,
            unread: false,
            createdAt: 1,
            lastActivityAt: 1,
          });
          // Thread still awaiting machine placement: must not start local CLI polling.
          yield* store.insertThread({
            id: "agy-pending" as ThreadId,
            projectId: localProject.id,
            title: "Pending placement Gemini thread",
            userNamed: false,
            model: { agent: "antigravity", model: "gemini-4-neon" },
            mode: "default",
            checkout: { kind: "main", path: "/work/repo" },
            awaitingMachine: {
              since: 1,
            },
            labels: [],
            pinned: false,
            parked: false,
            unread: false,
            createdAt: 1,
            lastActivityAt: 1,
          });
          // Workspace whose only project is a remote machine: must not trigger local polling.
          yield* store.putWorkspace({
            workspace: {
              id: "ws-remote" as WorkspaceId,
              name: "remote-ws",
              projectIds: [remoteProject.id],
              homeProjectId: remoteProject.id,
              createdAt: 1,
            },
            charter: {
              ...DEFAULT_CHARTER,
              workerModels: [{ agent: "antigravity", model: "gemini-4-neon" }],
            },
            groups: {},
          });
          yield* poller.refresh;
          expect(calls).toBe(0);

          // Adding a local Antigravity thread enables polling.
          yield* store.insertThread({
            id: "agy-local" as ThreadId,
            projectId: localProject.id,
            title: "Local Gemini thread",
            userNamed: false,
            model: { agent: "antigravity", model: "gemini-4-neon" },
            mode: "default",
            checkout: { kind: "main", path: "/work/repo" },
            labels: [],
            pinned: false,
            parked: false,
            unread: false,
            createdAt: 2,
            lastActivityAt: 2,
          });
          yield* TestClock.adjust(LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(1);
          expect((yield* readings.current).some((x) => x.agent === "antigravity")).toBe(true);

          // Removing the last local thread stops future polls even while prior readings remain stored.
          yield* store.removeThread("agy-local" as ThreadId);
          yield* TestClock.adjust(ANTIGRAVITY_LIMIT_POLL_MS);
          yield* poller.refresh;
          expect(calls).toBe(1);
        }).pipe(
          Effect.provide(
            UsageLimitPoller.layer.pipe(
              Layer.provideMerge(UsageLimitReadings.layer),
              Layer.provideMerge(EventHub.layer),
              Layer.provideMerge(ThreadStore.layerSqlite(":memory:")),
              Layer.provide(
                Layer.succeed(AgentHosts)(
                  AgentHosts.fromHosts([
                    host(
                      "antigravity",
                      Effect.sync(() => {
                        calls++;
                        return [report("five_hour", 0.3), report("seven_day", 0.15)];
                      }),
                    ),
                  ]),
                ),
              ),
            ),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect("fails closed for Antigravity polling when ThreadStore is absent", () =>
    Effect.gen(function* () {
      let calls = 0;
      yield* Effect.gen(function* () {
        const poller = yield* UsageLimitPoller;
        yield* poller.refresh;
        expect(calls).toBe(0);
      }).pipe(
        Effect.provide(
          UsageLimitPoller.layer.pipe(
            Layer.provide(
              Layer.succeed(UsageLimitReadings)(
                UsageLimitReadings.of({
                  current: Effect.succeed([]),
                  all: Effect.succeed([]),
                  replaceSubscription: () => Effect.void,
                  record: () => Effect.void,
                  changes: Stream.empty,
                  admitted: () => Effect.void,
                  history: () =>
                    Effect.succeed({ from: 0, to: 0, step: 0, windows: [], credits: [] }),
                }),
              ),
            ),
            Layer.provideMerge(EventHub.layer),
            Layer.provide(
              Layer.succeed(AgentHosts)(
                AgentHosts.fromHosts([
                  host(
                    "antigravity",
                    Effect.sync(() => {
                      calls++;
                      return [report("five_hour", 0.3)];
                    }),
                  ),
                ]),
              ),
            ),
          ),
        ),
        Effect.scoped,
      );
    }),
  );
});
