// Moving a thread that works in its profile's repositories onto another joined machine, once the
// one it was on is gone with its disk (`ProfileStarter.moveOne`). The machines' work on folders is
// real git over a bare remote; their hosts and the runtime are stubs.
import { describe, expect, it } from "@effect/vitest";
import {
  applySettingsPatch,
  type Checkout,
  DEFAULT_SETTINGS,
  HostId,
  HostUnavailable,
  type Thread,
  ThreadId,
  ThreadNotFound,
} from "@gram/contracts";
import { profileBindingOf, type ThreadProfile } from "@gram/contracts/server";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hasGit, makeRepo, removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { cloneIdentityOf } from "../host/repos.ts";
import type { RestoreRequest } from "../host/stop.ts";
import { FILE, IDLE, live, replaced } from "../host/stop-test-fixtures.ts";
import { makeAdmission } from "../host/admission.ts";
import { stopOn } from "../host/stop.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { MACHINE_STILL_THERE, makeProfileStarter, NOT_MOVABLE } from "./start.ts";

const GONE = HostId.make("machine-gone");
const NEXT = HostId.make("machine-next");
const ID = ThreadId.make("0b6c1d1e-6a39-4c8a-9a4e-6f2b8c1d2e3f");
const URL = "https://git.example.test/acme/widgets";
const BRANCH = "thread/0b6c1d1e";

const profile = (urls: ReadonlyArray<string> = [URL]): ThreadProfile => ({
  version: 1,
  agent: "claude",
  charter: "You fix the build.",
  files: [{ path: "AGENTS.md", content: "# House rules\n" }],
  model: { model: "fake-model" },
  connectors: {},
  workplace: { kind: "repositories", repositories: urls.map((url) => ({ url })) },
});

/** A machine with a clone and the thread's worktree in it, and the thread placed there. */
const working = Effect.gen(function* () {
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const origin = join(dir, "origin.git");
  const seed = makeRepo(dir);
  run(dir, "clone", "--bare", "--quiet", seed, origin);
  const clone = join(dir, "machine", "widgets");
  run(dir, "clone", "--quiet", "--branch", "main", origin, clone);
  const cwd = join(dir, "machine", "worktrees", "t");
  run(clone, "worktree", "add", "--quiet", "-b", BRANCH, cwd);
  const identity = cloneIdentityOf(URL)!;
  const checkout: Checkout = {
    kind: "worktree",
    path: cwd,
    hostId: GONE,
    branch: BRANCH,
    cloneIdentity: identity,
  };
  const old = stopOn({
    proc: yield* Proc,
    busy: Effect.succeed(IDLE),
    admission: makeAdmission(),
    protocols: FILE,
  });
  return {
    origin,
    clone,
    cwd,
    checkout,
    save: old.keep({ checkouts: [{ threadId: ID, cwd }] }),
    /** The machine goes, and its disk with it. */
    lose: () => removeDir(join(dir, "machine")),
  };
});

type Working = Effect.Success<typeof working>;

const setup = (
  at: Working,
  options: {
    readonly thread?: Partial<Thread>;
    readonly putBack?: "none" | "fails";
    readonly whileRestoring?: () => void;
  } = {},
) =>
  Effect.gen(function* () {
    const next = yield* replaced(at.origin, at.clone);
    let stored = {
      id: ID,
      checkout: at.checkout,
      profile: profileBindingOf(profile()),
      ...options.thread,
    } as Thread;
    const calls: Array<string> = [];
    const online = new Set([NEXT]);
    const restore = next.stop.restore!;
    const starter = makeProfileStarter({
      store: {
        getSettings: Effect.succeed(
          applySettingsPatch(DEFAULT_SETTINGS, { hosting: { enabled: true } }),
        ),
        listProfiles: Effect.succeed([]),
        ensureProject: () => Effect.void as never,
        getThread: (threadId) =>
          threadId === ID ? Effect.succeed(stored) : Effect.fail(new ThreadNotFound({ threadId })),
        listClosed: Effect.succeed([]),
      },
      runtimes: {
        create: () => Effect.die("not created"),
        close: () => Effect.die("not closed"),
        relocate: (_threadId, plan) =>
          Effect.gen(function* () {
            const checkout = yield* plan.prepare;
            stored = { ...(plan.rewrite?.({ ...stored, checkout }) ?? stored), checkout };
            return stored;
          }),
      },
      dataDir: next.disk,
      lostTurn: {
        owed: () => Effect.succeed(true),
        send: (_threadId, work) => Effect.sync(() => void calls.push(`continue ${work}`)),
      },
      machines: { get: (id) => ({ id, name: id }) },
      hosts: {
        get: (id) =>
          online.has(id)
            ? Effect.succeed({
                id,
                name: id,
                threadPlaces: {
                  make: () => Effect.die("no folder of its own is made"),
                  lay: (path: string) =>
                    Effect.sync(() => {
                      calls.push(`lay ${path}`);
                      return { laid: [] };
                    }),
                  remove: () => Effect.die("no folder of its own is removed"),
                },
              } as unknown as WorkerHost)
            : Effect.fail(new HostUnavailable({ hostId: id, message: `No machine "${id}".` })),
      },
      repositories: {
        prepare: (_threadId, repositories, to) =>
          Effect.sync(() => {
            calls.push(`fresh ${repositories.map((each) => each.url).join(" ")}`);
            const checkout: Checkout = { ...at.checkout, path: "/fresh/t", hostId: to! };
            return { projectRoot: "/origins/widgets", checkout, extraCheckouts: [] };
          }),
        exclude: () => Effect.void,
        discard: (checkout) => Effect.sync(() => void calls.push(`discard ${checkout.path}`)),
      },
      ...(options.putBack === "none"
        ? {}
        : {
            putBack: (_to: HostId, request: RestoreRequest) =>
              options.putBack === "fails"
                ? Effect.fail({ message: "The remote refused the fetch." })
                : restore(request).pipe(
                    Effect.tap(() => Effect.sync(() => options.whileRestoring?.())),
                  ),
          }),
    });
    const move = starter.moveOne(ID, NEXT, profile(), { lost: true });
    return { starter, move, calls, online, current: () => stored };
  });

describe.skipIf(!hasGit)("moving a thread that works in repositories to another machine", () => {
  it.live("puts back its commits and uncommitted files as last saved, and goes on once", () =>
    Effect.gen(function* () {
      const at = yield* working;
      write(join(at.cwd, "done.txt"), "committed, never pushed\n");
      run(at.cwd, "add", "done.txt");
      run(
        at.cwd,
        "-c",
        "user.email=t@t",
        "-c",
        "user.name=t",
        "commit",
        "--quiet",
        "-m",
        "half of it",
      );
      write(join(at.cwd, "half.txt"), "not committed\n");
      yield* at.save;
      at.lose();
      expect(existsSync(at.cwd)).toBe(false);

      const { move, calls, current } = yield* setup(at);
      expect((yield* move).moved).toBe(true);
      expect(current().checkout).toEqual({ ...at.checkout, hostId: NEXT });
      expect(readFileSync(join(at.cwd, "done.txt"), "utf8")).toBe("committed, never pushed\n");
      expect(readFileSync(join(at.cwd, "half.txt"), "utf8")).toBe("not committed\n");
      expect(run(at.cwd, "log", "-1", "--format=%s").trim()).toBe("half of it");
      expect(run(at.cwd, "status", "--porcelain").trim()).toBe("?? half.txt");
      expect(run(at.cwd, "branch", "--show-current").trim()).toBe(BRANCH);
      expect(calls).toEqual([`lay ${at.cwd}`, "continue saved"]);

      expect((yield* move).moved).toBe(false);
      expect(calls).toHaveLength(2);
    }).pipe(Effect.scoped, live),
  );

  it.live("makes a fresh checkout when nothing was ever saved, and says so to the agent", () =>
    Effect.gen(function* () {
      const at = yield* working;
      at.lose();
      const { move, calls, current } = yield* setup(at);
      expect((yield* move).moved).toBe(true);
      expect(current().checkout).toMatchObject({ path: "/fresh/t", hostId: NEXT });
      expect(calls).toEqual([`fresh ${URL}`, "lay /fresh/t", "continue fresh"]);
    }).pipe(Effect.scoped, live),
  );

  it.live("never makes a fresh checkout in place of saved work it couldn't put back", () =>
    Effect.gen(function* () {
      const at = yield* working;
      write(join(at.cwd, "half.txt"), "not committed\n");
      yield* at.save;
      at.lose();
      const { move, calls, current } = yield* setup(at, { putBack: "fails" });
      expect((yield* move.pipe(Effect.flip)).message).toContain("The remote refused the fetch.");
      expect(calls).toEqual([]);
      expect(current().checkout.hostId).toBe(GONE);
    }).pipe(Effect.scoped, live),
  );

  it.live("takes a try that was cut short up again on the same machine", () =>
    Effect.gen(function* () {
      const at = yield* working;
      write(join(at.cwd, "half.txt"), "not committed\n");
      yield* at.save;
      at.lose();
      const { starter, move, calls, online, current } = yield* setup(at, {
        whileRestoring: () => online.add(GONE),
      });
      expect((yield* move.pipe(Effect.flip)).message).toBe(MACHINE_STILL_THERE);
      expect(calls).toEqual([`lay ${at.cwd}`, `discard ${at.cwd}`]);
      online.delete(GONE);
      const again = yield* setup(at);
      expect((yield* again.move).moved).toBe(true);
      expect(again.current().checkout.hostId).toBe(NEXT);
      expect(readFileSync(join(at.cwd, "half.txt"), "utf8")).toBe("not committed\n");
      expect(current().checkout.hostId).toBe(GONE);
      expect(starter).toBeDefined();
    }).pipe(Effect.scoped, live),
  );

  it.live(
    "refuses a thread with folders its profile doesn't name, or no way to put them back",
    () =>
      Effect.gen(function* () {
        const at = yield* working;
        at.lose();
        for (const options of [
          { putBack: "none" as const },
          { thread: { additionalDirectories: ["/elsewhere"] } },
          { thread: { currentCheckout: { ...at.checkout, path: "/followed" } } },
          { thread: { extraCheckouts: [{ ...at.checkout, path: "/second" }] } },
          { thread: { checkout: { ...at.checkout, cloneIdentity: cloneIdentityOf(`${URL}-2`)! } } },
        ]) {
          const { move, calls } = yield* setup(at, options);
          expect((yield* move.pipe(Effect.flip)).message).toBe(NOT_MOVABLE);
          expect(calls).toEqual([]);
        }
      }).pipe(Effect.scoped, live),
  );
});
