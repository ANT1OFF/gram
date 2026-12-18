import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import {
  StashId,
  ThreadNotFound,
  TurnId,
  type RecapView,
  type Thread,
  type ThreadId,
  type ThreadSuggestions,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadAssist } from "../../helper/assist.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { hydrateHandlers } from "./hydrate.ts";

const makeLayer = (
  dbPath: string,
  options: {
    readonly recap?: RecapView | undefined;
    readonly suggestions?: ThreadSuggestions | undefined;
    readonly onRecap?: () => void;
    readonly onSuggestions?: () => void;
  } = {},
) =>
  Layer.mergeAll(
    ThreadStore.layerSqlite(dbPath).pipe(Layer.orDie),
    Layer.succeed(ThreadRuntimes, {
      browserStatusOf: () => Effect.succeed({ state: "off" } as const),
      browserNotReadyOf: () => Effect.succeed(undefined),
    } as unknown as ThreadRuntimes["Service"]),
    Layer.succeed(ThreadAssist, {
      recap: () =>
        Effect.sync(() => {
          options.onRecap?.();
          return options.recap;
        }),
      suggestions: () =>
        Effect.sync(() => {
          options.onSuggestions?.();
          return options.suggestions;
        }),
    } as unknown as ThreadAssist["Service"]),
  );

describe("thread.hydrate", () => {
  it.effect("returns browser status, stashes, prompt history and optional assist in one call", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = mkdtempSync(join(tmpdir(), "gram-hydrate-"));
        yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
        let recapCalls = 0;
        let suggestCalls = 0;
        const threadId = "t-hydrate" as ThreadId;
        const recap: RecapView = {
          threadId,
          recap: { recap: "Done.", next: null, replies: ["Ship it"] },
          lastActiveAt: 100,
          turnId: TurnId.make("turn-1"),
        };
        const suggestions: ThreadSuggestions = {
          threadId,
          turnId: TurnId.make("turn-1"),
          replies: ["Ship it"],
        };
        const layer = makeLayer(join(dir, "gram.db"), {
          recap,
          suggestions,
          onRecap: () => {
            recapCalls++;
          },
          onSuggestions: () => {
            suggestCalls++;
          },
        });
        yield* Effect.gen(function* () {
          const store = yield* ThreadStore;
          const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
          yield* store.insertThread({
            id: threadId,
            projectId: project.id,
            title: "Hydrate me",
            userNamed: false,
            model: { agent: "claude", model: "opus" },
            mode: "default",
            checkout: { kind: "main", path: "/work/repo" },
            labels: [],
            pinned: false,
            parked: false,
            unread: false,
            createdAt: 1,
            lastActivityAt: 100,
          } as unknown as Thread);
          yield* store.upsertMessage(threadId, {
            id: "m1",
            role: "user",
            parts: [{ type: "text", text: "first prompt" }],
          } as never);
          yield* store.putStash({
            id: StashId.make("stash-0001"),
            threadId,
            text: "saved draft",
            attachments: [],
            createdAt: 50,
          });

          const handlers = yield* hydrateHandlers;

          const base = yield* handlers["thread.hydrate"]({ threadId });
          expect(base.browserStatus).toEqual({ state: "off" });
          expect(base.stashes).toHaveLength(1);
          expect(base.stashes[0]?.text).toBe("saved draft");
          expect(base.promptHistory).toEqual(["first prompt"]);
          expect(base.recap).toBeUndefined();
          expect(base.suggestions).toBeUndefined();
          expect(recapCalls).toBe(0);
          expect(suggestCalls).toBe(0);

          const full = yield* handlers["thread.hydrate"]({
            threadId,
            includeRecap: true,
            includeSuggestions: true,
          });
          expect(full.recap).toEqual(recap);
          expect(full.suggestions).toEqual(suggestions);
          expect(recapCalls).toBe(1);
          expect(suggestCalls).toBe(1);

          const missing = yield* Effect.flip(
            handlers["thread.hydrate"]({ threadId: "t-missing" as ThreadId }),
          );
          expect(missing).toBeInstanceOf(ThreadNotFound);
        }).pipe(Effect.provide(layer));
      }),
    ),
  );
});
