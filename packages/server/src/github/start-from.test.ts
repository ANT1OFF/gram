import * as os from "node:os";
import { describe, expect, it } from "@effect/vitest";
import { asGhCaller, Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { markGithubRelayed } from "../embedding/github-relay.ts";
import { testTools } from "../git/test-tools.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { startFromHandlers } from "./start-from.ts";

const ISSUE = JSON.stringify({
  number: 42,
  title: "Sign-in fails",
  body: "Steps to reproduce",
  state: "open",
  html_url: "https://github.com/example/api/issues/42",
  repository_url: "https://api.github.com/repos/example/api",
});

const answer = (stdout: string) => ({ status: 0, stdout, stderr: "", truncated: false });

/** A repository whose origin is `example/api` on GitHub; every `gh` call is recorded. */
const fakeProc = (calls: string[][]) =>
  Layer.succeed(Proc, {
    run: (bin: string, args: ReadonlyArray<string>) =>
      Effect.sync(() => {
        if (bin === "gh") calls.push([...args]);
        if (bin === "git" && args.includes("remote.origin.url")) {
          return answer("https://github.com/example/api.git\n");
        }
        if (bin === "gh" && args[0] === "api") return answer(ISSUE);
        return { status: 1, stdout: "", stderr: "unexpected", truncated: false };
      }),
  } as unknown as Proc["Service"]);

const noStore = Layer.succeed(ThreadStore, {
  listProjects: Effect.succeed([]),
} as unknown as ThreadStore["Service"]);

const handlers = (gh: "ready" | "signed-out" | "missing", calls: string[][]) =>
  startFromHandlers.pipe(
    Effect.provide(
      Layer.mergeAll(testTools({ git: true, gh, claude: false }), fakeProc(calls), noStore),
    ),
  );

const root = os.tmpdir();

describe("startFromHandlers", () => {
  it.effect("behind a relay, says branches are left for a search made for no thread", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const h = yield* handlers("ready", calls);
      markGithubRelayed(true);
      const search = h["startFrom.search"]({ projectRoot: root, query: "", number: 42 });
      expect(yield* search).toEqual({ gh: "signedOut", items: [] });
      expect(calls).toEqual([]);
      const forThread = yield* search.pipe(asGhCaller({ GH_TOKEN: "gram-thread:thr_1" }));
      expect(forThread.gh).toBe("ready");
    }).pipe(Effect.ensuring(Effect.sync(() => markGithubRelayed(false)))),
  );

  it.effect("says why without gh, and runs nothing", () =>
    Effect.gen(function* () {
      for (const [gh, reach] of [
        ["missing", "missing"],
        ["signed-out", "signedOut"],
      ] as const) {
        const calls: string[][] = [];
        const h = yield* handlers(gh, calls);
        expect(yield* h["startFrom.search"]({ projectRoot: root, query: "", number: 42 })).toEqual({
          gh: reach,
          items: [],
        });
        expect(yield* h["issues.assigned"]()).toEqual({ gh: reach, issues: [] });
        expect(calls).toEqual([]);
      }
    }),
  );

  it.effect("reads an issue of the project's own repository by number", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const h = yield* handlers("ready", calls);
      const found = yield* h["startFrom.search"]({ projectRoot: root, query: "#42", number: 42 });
      expect(found.items).toEqual([
        {
          kind: "issue",
          repo: "example/api",
          number: 42,
          title: "Sign-in fails",
          url: "https://github.com/example/api/issues/42",
          state: "open",
        },
      ]);
      expect(found).toMatchObject({ origin: "example/api" });
      const issue = yield* h["startFrom.issue"]({
        projectRoot: root,
        repo: "example/api",
        number: 42,
      });
      expect(issue.body).toBe("Steps to reproduce");
    }),
  );

  it.effect("never reads another repository through this login", () =>
    Effect.gen(function* () {
      const calls: string[][] = [];
      const h = yield* handlers("ready", calls);
      const found = yield* h["startFrom.search"]({
        projectRoot: root,
        query: "",
        repo: "someone/private",
        number: 1,
      });
      expect(found).toEqual({ gh: "ready", items: [], origin: "example/api" });
      const refused = yield* h["startFrom.issue"]({
        projectRoot: root,
        repo: "someone/private",
        number: 1,
      }).pipe(Effect.flip);
      expect(refused._tag).toBe("InvalidState");
      expect(calls).toEqual([]);
    }),
  );
});
