import { describe, expect, it } from "@effect/vitest";
import { HostId, type Thread } from "@gram/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { ServerConfig } from "../config.ts";
import { GitHubRelayLive } from "../embedding/github-relay.ts";
import { cloneFolderOf, cloneIdentityOf } from "../host/repos.ts";
import {
  atAutonomy,
  completeTurn,
  makeWorld,
  openOrchestrator,
  spawn,
  withServer,
} from "../orchestration/test-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { TEST_CONFIG } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { MergeRecheckMs } from "./merge-when-ready.ts";
import { hasGit } from "./test-repo.ts";

/**
 * From arming a merge to the merge, with nothing of GitHub faked in this server: the real `gh`
 * through the real relay to `GRAM_TEST_GITHUB_ROUTE`, an embedder's route it runs for this test.
 * Behind it `acme/app#12` is open and ready. `GRAM_TEST_EXPECT` is what should come of it.
 */
const ROUTE = process.env["GRAM_TEST_GITHUB_ROUTE"];
const EXPECTED = process.env["GRAM_TEST_EXPECT"] ?? "merged";
/** Where to write what each tool answered, for the embedder's own checks. */
const ANSWERS = process.env["GRAM_TEST_ANSWERS"];

const MACHINE = HostId.make("m-0123456789abcdef01234567");
const ORIGIN = "https://github.com/acme/app.git";
const folder = cloneFolderOf(ORIGIN);
const CLONE = `/home/invented/gram-host/repos/${"folder" in folder ? folder.folder : ""}`;
const WORKTREE = "/home/invented/gram-host/worktrees/app/feat-ready";
const BRANCH = "feat/ready";

const armed = (thread: Thread) => thread.boundPr?.mergeWhenReady !== undefined;

describe.skipIf(!hasGit || ROUTE === undefined)("an armed merge through a relay", () => {
  it.live(
    `ends as ${EXPECTED}`,
    () =>
      Effect.gen(function* () {
        const world = yield* makeWorld;
        world.relayed = true;
        world.joinedMachine = {
          id: MACHINE,
          online: true,
          worktrees: new Map([[WORKTREE, { clone: CLONE, origin: ORIGIN, branch: BRANCH }]]),
        };
        yield* withServer(
          world,
          Effect.gen(function* () {
            const store = yield* ThreadStore;
            const registry = yield* AppToolRegistry;
            yield* store.updateSettings((settings) => ({
              ...settings,
              hosting: { enabled: true },
            }));
            const short = mkdtempSync("/tmp/gram-relay-");
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => rmSync(short, { recursive: true, force: true })),
            );
            yield* Layer.build(
              GitHubRelayLive.pipe(
                Layer.provide(Layer.succeed(ThreadStore, store)),
                Layer.provide(
                  ServerConfig.layer({
                    ...TEST_CONFIG,
                    dataDir: short,
                    headless: true,
                    githubRoute: { url: ROUTE!, token: "route-token" },
                  }),
                ),
              ),
            );
            const { session, thread, workspaceId } = yield* openOrchestrator(world);
            const worker = yield* spawn(session, { feature: "relayed" });
            yield* completeTurn(worker.session);
            yield* atAutonomy(thread, "full");
            yield* store.updateWorkspace(workspaceId, (state) => ({
              ...state,
              charter: { ...state.charter, mergeReviewPolicy: "solo" },
            }));
            yield* (yield* ThreadRuntimes).updateThread(worker.thread.id, (t) => ({
              ...t,
              checkout: {
                kind: "worktree" as const,
                path: WORKTREE,
                repoRoot: CLONE,
                branch: BRANCH,
                hostId: MACHINE,
                cloneIdentity: cloneIdentityOf(ORIGIN)!,
              },
            }));
            const tool = (name: string) =>
              registry
                .forTransport(worker.thread.id, "worker")
                .find((each) => each.descriptor.name === name);
            const seen: Array<readonly [string, unknown]> = [];
            const ask = (name: string, input: Record<string, unknown> = {}) =>
              (tool(name)?.run(input) ?? Effect.succeed("no such tool here")).pipe(
                Effect.catch((error) => Effect.succeed({ refused: String(error.message) })),
                Effect.tap((answer) => Effect.sync(() => void seen.push([name, answer]))),
              );
            yield* ask("pr_bind");
            yield* ask("pr_bind", { repo: "acme/app", number: 12 });
            yield* ask("pr_status", { refresh: true });
            yield* Effect.sleep(Duration.seconds(3));
            yield* ask("pr_status");
            yield* ask("merge_when_ready", { pr: "acme/app#12" });
            const fake = yield* FakeAgentControl;
            const told = Effect.gen(function* () {
              const agent = fake.sessions.findLast((s) => s.options.threadId === worker.thread.id);
              const queued = (yield* store.listQueue(worker.thread.id)).map((item) => item.input);
              return [...(agent?.sent ?? []), ...(agent?.steered ?? []), ...queued].map(
                (input) => input.text,
              );
            });
            const started = Date.now();
            while (Date.now() - started < 25_000) {
              if (!armed(yield* store.getThread(worker.thread.id))) break;
              yield* Effect.sleep(Duration.millis(200));
            }
            yield* ask("pr_status", { refresh: true });
            yield* ask("list_open_prs", { refresh: true });
            yield* ask("pr_review_state", { refresh: true });
            if (ANSWERS !== undefined)
              writeFileSync(ANSWERS, JSON.stringify({ seen, told: (yield* told).slice(1) }));
            const merged = (yield* told).some((text) => text.startsWith("Gram merged acme/app#12"));
            expect(merged ? "merged" : "not merged").toBe(EXPECTED);
          }),
        );
      }).pipe(Effect.scoped, Effect.provideService(MergeRecheckMs, 1_000)),
    90_000,
  );
});
