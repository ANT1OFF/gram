// Moving a thread started from a profile onto another joined machine, once the machine it was on
// has gone away for good (`ProfileStarter.moveOne`). Over stubs of the machines' hosts and the
// runtime; how a waiting session follows the move is in `host/placed-move.test.ts`.
import { describe, expect, it } from "@effect/vitest";
import {
  applySettingsPatch,
  InvalidState,
  DEFAULT_SETTINGS,
  HostId,
  HostUnavailable,
  LOCAL_HOST_ID,
  type Thread,
  ThreadId,
  ThreadNotFound,
} from "@gram/contracts";
import { profileBindingOf, type ProfileFile, type ThreadProfile } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostThreadPlaces } from "../host/thread-places.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import {
  MACHINE_STILL_THERE,
  makeProfileStarter,
  NOT_MOVABLE,
  NOT_THE_THREADS_OWNER,
  OWNER_UNKNOWN,
  THREAD_AT_WORK,
} from "./start.ts";

const GONE = HostId.make("machine-gone");
const NEXT = HostId.make("machine-next");
const ID = ThreadId.make("0b6c1d1e-6a39-4c8a-9a4e-6f2b8c1d2e3f");
const ON = applySettingsPatch(DEFAULT_SETTINGS, { hosting: { enabled: true } });
const OFF = DEFAULT_SETTINGS;

const profile = (over: Partial<ThreadProfile> = {}): ThreadProfile => ({
  version: 1,
  agent: "claude",
  charter: "You answer questions about the release.",
  files: [{ path: "AGENTS.md", content: "# House rules\n" }],
  model: { model: "fake-model" },
  connectors: {},
  workplace: { kind: "none" },
  ...over,
});

const folder = (threadId: string, root = "/sandbox/repos") => `${root}/.threads/${threadId}`;

const placedThread = (over: Partial<Thread> = {}): Thread =>
  ({
    id: ID,
    checkout: { kind: "main", path: folder(ID), hostId: GONE },
    profile: profileBindingOf(profile()),
    ...over,
  }) as Thread;

const setup = (
  options: {
    readonly thread?: Thread | undefined;
    readonly online?: ReadonlyArray<HostId>;
    readonly root?: string;
    readonly settings?: typeof ON;
    readonly closed?: boolean;
    /** Each machine's record, as #475's on-demand hosts carry their owner. Absent: unowned. */
    readonly records?: Readonly<Record<string, object | undefined>>;
    /** What putting the thread's session to rest answers, and the thread's status then. */
    readonly rest?: "rested" | "none" | "working";
    readonly status?: "starting" | "running" | "idle";
    /** Called as the folder is made on the target: a machine coming back, say. */
    readonly whileMaking?: () => void;
    /** Whether the thread lost a turn with its machine (`LostContinuation.owed`). */
    readonly lostTurn?: boolean;
  } = {},
) => {
  const dataDir = mkdtempSync(join(tmpdir(), "gram-profile-move-"));
  let stored =
    options.thread === undefined && "thread" in options
      ? undefined
      : (options.thread ?? placedThread());
  const calls: Array<string> = [];
  const made: Array<{ readonly threadId: ThreadId; readonly files: ReadonlyArray<ProfileFile> }> =
    [];
  const places: HostThreadPlaces = {
    make: (threadId, files, how) =>
      Effect.sync(() => {
        calls.push(how?.keep === true ? `keep ${threadId}` : `make ${threadId}`);
        made.push({ threadId, files });
        options.whileMaking?.();
        return { path: folder(threadId, options.root) };
      }),
    lay: () => Effect.die("not laid"),
    remove: (threadId) => Effect.sync(() => void calls.push(`remove ${threadId}`)),
  };
  const online = new Set(options.online ?? [NEXT]);
  const starter = makeProfileStarter({
    store: {
      getSettings: Effect.succeed(options.settings ?? ON),
      listProfiles: Effect.succeed([]),
      ensureProject: () => Effect.void as never,
      getThread: (threadId) =>
        stored === undefined || stored.id !== threadId
          ? Effect.fail(new ThreadNotFound({ threadId }))
          : Effect.succeed(stored),
      listClosed: Effect.succeed(
        options.closed === true ? [{ thread: placedThread() } as never] : [],
      ),
    },
    runtimes: {
      create: () => Effect.die("not created"),
      close: () => Effect.die("not closed"),
      // As the runtime's fence does (its own tests are in `runtime/thread-runtimes.test.ts`):
      // a thread at work is refused; any session stops; the placement changes after `prepare`;
      // the queue goes on once it lets go, whether or not it moved.
      relocate: (threadId, plan) =>
        Effect.gen(function* () {
          if (plan.endWork !== true && options.rest === "working" && options.status !== "starting")
            return yield* new InvalidState({ message: "the thread is at work", threadId });
          calls.push(`stop ${threadId}`);
          return yield* Effect.gen(function* () {
            const checkout = yield* plan.prepare;
            calls.push(`move ${threadId} ${checkout.hostId}`);
            const current = stored;
            if (current === undefined) return yield* new ThreadNotFound({ threadId });
            stored = { ...(plan.rewrite?.(current) ?? current), checkout };
            return stored;
          }).pipe(Effect.ensuring(Effect.sync(() => void calls.push(`release ${threadId}`))));
        }),
    },
    dataDir,
    lostTurn: {
      owed: () => Effect.succeed(options.lostTurn === true),
      send: (threadId, _work, words) =>
        Effect.sync(() => {
          calls.push(`continue ${threadId}`);
          if (words !== undefined) calls.push(words);
        }),
    },
    machines: {
      get: (id) =>
        options.records !== undefined && id in options.records
          ? options.records[id]
          : { id, name: id },
    },
    hosts: {
      get: (id) =>
        online.has(id)
          ? Effect.succeed({ id, name: id, threadPlaces: places } as unknown as WorkerHost)
          : Effect.fail(new HostUnavailable({ hostId: id, message: `No machine "${id}".` })),
    },
  });
  return {
    starter,
    online,
    calls,
    made,
    current: () => stored,
    cleanup: () => rmSync(dataDir, { recursive: true }),
  };
};

describe("moving a profile thread to another machine", () => {
  it.effect("makes its folder again on the new machine, with its files, and places it there", () =>
    Effect.gen(function* () {
      const { starter, calls, made, current, cleanup } = setup();
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const { thread, moved } = yield* starter.moveOne(ID, NEXT, profile());
      expect(moved).toBe(true);
      expect(thread.checkout).toEqual({ kind: "main", path: folder(ID), hostId: NEXT });
      expect(current()?.checkout.hostId).toBe(NEXT);
      // Anything a failed move left there goes first.
      // What waited in its queue goes, on the new machine.
      expect(calls).toEqual([
        `stop ${ID}`,
        `remove ${ID}`,
        `make ${ID}`,
        `move ${ID} ${NEXT}`,
        `release ${ID}`,
      ]);
      expect(made[0]?.files).toEqual([{ path: "AGENTS.md", content: "# House rules\n" }]);
      // Asked again: it is there already, and nothing more is done.
      const again = yield* starter.moveOne(ID, NEXT, profile());
      expect(again.moved).toBe(false);
      expect(calls).toHaveLength(5);
    }),
  );

  it.effect("moves with an empty folder when no profile is given", () =>
    Effect.gen(function* () {
      const { starter, made, cleanup } = setup();
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      yield* starter.moveOne(ID, NEXT);
      expect(made[0]?.files).toEqual([]);
    }),
  );

  it.effect("never takes a thread off a machine that is online", () =>
    Effect.gen(function* () {
      const { starter, calls, cleanup } = setup({ online: [GONE, NEXT] });
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const error = yield* starter.moveOne(ID, NEXT, profile()).pipe(Effect.flip);
      expect(error.message).toBe(MACHINE_STILL_THERE);
      expect(calls).toEqual([]);
    }),
  );

  it.effect("refuses a machine that isn't online, and this machine", () =>
    Effect.gen(function* () {
      const { starter, calls, cleanup } = setup({ online: [] });
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const away = yield* starter.moveOne(ID, NEXT).pipe(Effect.flip);
      expect(away.message).toContain(NEXT);
      yield* starter.moveOne(ID, LOCAL_HOST_ID).pipe(Effect.flip);
      expect(calls).toEqual([]);
    }),
  );

  it.effect("refuses another profile than the thread was started from", () =>
    Effect.gen(function* () {
      const { starter, calls, cleanup } = setup();
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const error = yield* starter
        .moveOne(ID, NEXT, profile({ charter: "You do whatever is asked." }))
        .pipe(Effect.flip);
      expect(error.message).toContain("isn't the profile");
      expect(calls).toEqual([]);
    }),
  );

  it.effect(
    "moves a thread started before the server knew all of its profile, and keeps it all",
    () =>
      Effect.gen(function* () {
        const model = { model: "fake-model", fallbacks: [{ model: "fake-small" }] };
        const other = { agent: "codex" as const, model: "fake-other" };
        const now = profile({
          replies: "sent",
          unattended: true,
          sharedFolder: "none",
          model: { ...model, fallbacks: [...model.fallbacks, other] },
        });
        const start = () => {
          const thread = placedThread({ profile: profileBindingOf(profile({ model })) });
          return setup({ thread, rest: "working", status: "running" });
        };
        const { starter, current, cleanup } = start();
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        const { moved } = yield* starter.moveOne(ID, NEXT, now, { lost: true });
        expect(moved).toBe(true);
        expect(current()?.checkout.hostId).toBe(NEXT);
        expect(current()?.profile).toEqual(profileBindingOf(now));

        for (const over of [
          { charter: "You do whatever is asked." },
          { autonomy: "full" },
          { commands: "none" },
          { connectors: { server: { name: "tools", url: "https://tools.example/mcp" } } },
          { model: { model: "fake-model", fallbacks: [{ model: "fake-large" }, other] } },
        ] satisfies ReadonlyArray<Partial<ThreadProfile>>) {
          const refused = start();
          yield* Effect.addFinalizer(() => Effect.sync(refused.cleanup));
          const error = yield* refused.starter
            .moveOne(ID, NEXT, { ...now, ...over }, { lost: true })
            .pipe(Effect.flip);
          expect(error.message).toContain("isn't the profile");
          expect(refused.calls).toEqual([]);
        }
      }),
  );

  it.effect("refuses a profile that no longer says what the thread was started with", () =>
    Effect.gen(function* () {
      const thread = placedThread({ profile: profileBindingOf(profile({ unattended: true })) });
      const { starter, calls, cleanup } = setup({ thread });
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const error = yield* starter.moveOne(ID, NEXT, profile()).pipe(Effect.flip);
      expect(error.message).toContain("isn't the profile");
      expect(calls).toEqual([]);
    }),
  );

  it.effect("refuses a machine that keeps thread folders elsewhere, leaving nothing there", () =>
    Effect.gen(function* () {
      const { starter, calls, current, cleanup } = setup({ root: "/elsewhere" });
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const error = yield* starter.moveOne(ID, NEXT).pipe(Effect.flip);
      expect(error.message).toContain("another path");
      expect(calls).toEqual([
        `stop ${ID}`,
        `remove ${ID}`,
        `make ${ID}`,
        `release ${ID}`,
        `remove ${ID}`,
      ]);
      expect(current()?.checkout.hostId).toBe(GONE);
    }),
  );

  it.effect("moves only a profile thread in a folder of its own on a joined machine", () =>
    Effect.gen(function* () {
      const refused = (thread: Thread) =>
        Effect.gen(function* () {
          const { starter, calls, cleanup } = setup({ thread });
          yield* Effect.addFinalizer(() => Effect.sync(cleanup));
          const error = yield* starter.moveOne(ID, NEXT).pipe(Effect.flip);
          expect(error.message).toBe(NOT_MOVABLE);
          expect(calls).toEqual([]);
        });
      const { profile: _profile, ...plain } = placedThread();
      // A person's own thread.
      yield* refused(plain);
      // A worktree of a repository the machine holds.
      yield* refused(
        placedThread({
          checkout: { kind: "worktree", path: folder(ID), hostId: GONE },
        }),
      );
      // A folder that isn't the thread's own.
      yield* refused(
        placedThread({ checkout: { kind: "main", path: "/home/ada/project", hostId: GONE } }),
      );
      // On this machine.
      yield* refused(placedThread({ checkout: { kind: "main", path: folder(ID) } }));
      // With more than its folder.
      yield* refused(
        placedThread({ extraCheckouts: [{ kind: "worktree", path: "/x", hostId: GONE }] }),
      );
    }),
  );

  it.effect("refuses with the hosted features off, and for a closed or unknown thread", () =>
    Effect.gen(function* () {
      const off = setup({ settings: OFF });
      yield* Effect.addFinalizer(() => Effect.sync(off.cleanup));
      expect((yield* off.starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toContain(
        "hosted features",
      );
      const closed = setup({ thread: undefined, closed: true });
      yield* Effect.addFinalizer(() => Effect.sync(closed.cleanup));
      expect((yield* closed.starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toContain(
        "closed",
      );
      const unknown = setup({ thread: undefined });
      yield* Effect.addFinalizer(() => Effect.sync(unknown.cleanup));
      expect((yield* unknown.starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
        NOT_MOVABLE,
      );
    }),
  );
});

/** A machine's record as #475 keeps one started for a person. */
const owned = (owner: string, onDemand = "thread") => ({ owner, onDemand });

describe("moving a profile thread keeps whose it is (REVIEW-477 1)", () => {
  it.effect("moves between machines started for the same person", () =>
    Effect.gen(function* () {
      const { starter, cleanup } = setup({
        records: { [GONE]: owned("ada"), [NEXT]: owned("ada") },
      });
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      expect((yield* starter.moveOne(ID, NEXT)).moved).toBe(true);
    }),
  );

  it.effect("never moves a thread onto another person's machine, or between owned and shared", () =>
    Effect.gen(function* () {
      for (const records of [
        { [GONE]: owned("ada"), [NEXT]: owned("bob") },
        { [GONE]: owned("ada"), [NEXT]: { id: NEXT } },
        { [GONE]: { id: GONE }, [NEXT]: owned("bob") },
        { [GONE]: owned("ada", "thread"), [NEXT]: owned("ada", "personal") },
      ]) {
        const { starter, calls, current, cleanup } = setup({ records });
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        const error = yield* starter.moveOne(ID, NEXT).pipe(Effect.flip);
        expect(error.message).toBe(NOT_THE_THREADS_OWNER);
        expect(calls).toEqual([]);
        expect(current()?.checkout.hostId).toBe(GONE);
      }
    }),
  );

  it.effect(
    "moves no thread from a machine registered before kinds onto one for threads placed by name",
    () =>
      Effect.gen(function* () {
        // A machine of no kind is open to every caller, so a thread on it is anyone's: a host for
        // one run's threads, which always names its owner, takes none of them.
        const { starter, cleanup } = setup({
          records: { [GONE]: { id: GONE }, [NEXT]: { onDemand: "thread", owner: "run/1" } },
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        expect((yield* starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
          NOT_THE_THREADS_OWNER,
        );
      }),
  );

  // Kept from before an on-demand host had to name its owner: no one may reach the thread but
  // the server, and its embedder's move gives it the owner the new host names, once.
  it.effect("moves a thread from an ownerless on-demand machine only onto an owned one", () =>
    Effect.gen(function* () {
      const claimed = setup({
        records: { [GONE]: { onDemand: "thread" }, [NEXT]: { onDemand: "thread", owner: "run/1" } },
      });
      yield* Effect.addFinalizer(() => Effect.sync(claimed.cleanup));
      expect((yield* claimed.starter.moveOne(ID, NEXT)).moved).toBe(true);
      const ownerless = setup({
        records: { [GONE]: { onDemand: "thread" }, [NEXT]: { onDemand: "thread" } },
      });
      yield* Effect.addFinalizer(() => Effect.sync(ownerless.cleanup));
      expect((yield* ownerless.starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
        NOT_THE_THREADS_OWNER,
      );
    }),
  );

  it.effect("never moves a run's thread onto another run's host, nor its person's own", () =>
    Effect.gen(function* () {
      for (const next of [
        { onDemand: "thread", owner: "run/2", person: "ada" },
        { onDemand: "personal", owner: "ada" },
      ]) {
        const { starter, cleanup } = setup({
          records: { [GONE]: { onDemand: "thread", owner: "run/1", person: "ada" }, [NEXT]: next },
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        expect((yield* starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
          NOT_THE_THREADS_OWNER,
        );
      }
    }),
  );

  it.effect(
    "never moves a thread from a machine for threads placed by name back to a shared one",
    () =>
      Effect.gen(function* () {
        const { starter, cleanup } = setup({
          records: { [GONE]: { onDemand: "thread" }, [NEXT]: { id: NEXT } },
        });
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        expect((yield* starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
          NOT_THE_THREADS_OWNER,
        );
      }),
  );

  it.effect(
    "refuses when the old machine's record is gone, as whose the thread is can't be told",
    () =>
      Effect.gen(function* () {
        const { starter, calls, cleanup } = setup({ records: { [GONE]: undefined } });
        yield* Effect.addFinalizer(() => Effect.sync(cleanup));
        expect((yield* starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(OWNER_UNKNOWN);
        expect(calls).toEqual([]);
      }),
  );
});

describe("moving a profile thread leaves nothing of it on the old machine (REVIEW-477 2)", () => {
  it.effect("stays when the old machine comes back while the new folder is made", () =>
    Effect.gen(function* () {
      let back: (() => void) | undefined;
      const { starter, online, calls, current, cleanup } = setup({ whileMaking: () => back?.() });
      back = () => online.add(GONE);
      yield* Effect.addFinalizer(() => Effect.sync(cleanup));
      const error = yield* starter.moveOne(ID, NEXT).pipe(Effect.flip);
      expect(error.message).toBe(MACHINE_STILL_THERE);
      // What was made for it there goes, and the thread is where it was.
      expect(calls).toEqual([
        `stop ${ID}`,
        `remove ${ID}`,
        `make ${ID}`,
        `release ${ID}`,
        `remove ${ID}`,
      ]);
      expect(current()?.checkout.hostId).toBe(GONE);
    }),
  );

  it.effect(
    "refuses a thread at work, and moves one whose session it put to rest or that is only opening",
    () =>
      Effect.gen(function* () {
        const working = setup({ rest: "working", status: "running" });
        yield* Effect.addFinalizer(() => Effect.sync(working.cleanup));
        expect((yield* working.starter.moveOne(ID, NEXT).pipe(Effect.flip)).message).toBe(
          THREAD_AT_WORK,
        );
        expect(working.calls).toEqual([]);
        for (const ready of [
          { rest: "rested" as const },
          { rest: "working" as const, status: "starting" as const },
        ]) {
          const moving = setup(ready);
          yield* Effect.addFinalizer(() => Effect.sync(moving.cleanup));
          expect((yield* moving.starter.moveOne(ID, NEXT)).moved).toBe(true);
          expect(moving.calls[0]).toBe(`stop ${ID}`);
        }
      }),
  );

  it.effect("moves a thread at work when told its machine is gone for good", () =>
    Effect.gen(function* () {
      const lost = setup({ rest: "working", status: "running" });
      yield* Effect.addFinalizer(() => Effect.sync(lost.cleanup));
      expect((yield* lost.starter.moveOne(ID, NEXT, undefined, { lost: true })).moved).toBe(true);
      expect(lost.current()?.checkout.hostId).toBe(NEXT);
    }),
  );

  it.effect("has the turn a machine gone for good took with it go on, once, after the move", () =>
    Effect.gen(function* () {
      const lost = setup({ rest: "working", status: "running", lostTurn: true });
      yield* Effect.addFinalizer(() => Effect.sync(lost.cleanup));
      yield* lost.starter.moveOne(ID, NEXT, undefined, { lost: true });
      expect(lost.calls.slice(-2)).toEqual([`release ${ID}`, `continue ${ID}`]);
      yield* lost.starter.moveOne(ID, NEXT, undefined, { lost: true });
      expect(lost.calls.filter((call) => call.startsWith("continue"))).toHaveLength(1);

      const given = setup({ rest: "working", status: "running", lostTurn: true });
      yield* Effect.addFinalizer(() => Effect.sync(given.cleanup));
      const upTo = { lost: true, continueTurn: false };
      expect((yield* given.starter.moveOne(ID, NEXT, undefined, upTo)).moved).toBe(true);
      expect(given.calls).not.toContain(`continue ${ID}`);

      const away = setup({ lostTurn: true });
      yield* Effect.addFinalizer(() => Effect.sync(away.cleanup));
      yield* away.starter.moveOne(ID, NEXT);
      expect(away.calls).not.toContain(`continue ${ID}`);
    }),
  );

  it.effect(
    "keeps the folder the new machine already holds, whether or not the move succeeds",
    () =>
      Effect.gen(function* () {
        const kept = setup({ rest: "working", status: "running" });
        yield* Effect.addFinalizer(() => Effect.sync(kept.cleanup));
        yield* kept.starter.moveOne(ID, NEXT, profile(), { lost: true, keepFolder: true });
        expect(kept.calls).toEqual([
          `stop ${ID}`,
          `keep ${ID}`,
          `move ${ID} ${NEXT}`,
          `release ${ID}`,
        ]);

        const refused = setup({ root: "/elsewhere" });
        yield* Effect.addFinalizer(() => Effect.sync(refused.cleanup));
        yield* refused.starter.moveOne(ID, NEXT, profile(), { keepFolder: true }).pipe(Effect.flip);
        expect(refused.calls).not.toContain(`remove ${ID}`);
      }),
  );

  it.effect("gives a thread its commands back, and changes nothing else of its profile", () =>
    Effect.gen(function* () {
      const held = profile({ charter: "You have no computer.", commands: "none" });
      const start = () => {
        const thread = placedThread({ profile: profileBindingOf(held) });
        return setup({ thread, rest: "working", status: "running", lostTurn: true });
      };
      const how = { lost: true, replaceProfile: true, continueWith: "You have a computer now." };

      const given = start();
      yield* Effect.addFinalizer(() => Effect.sync(given.cleanup));
      yield* given.starter.moveOne(ID, NEXT, profile(), how);
      expect(given.current()?.profile).toEqual(profileBindingOf(profile()));
      expect(given.calls.slice(-2)).toEqual([`continue ${ID}`, "You have a computer now."]);

      for (const [other, options] of [
        [profile(), { lost: true }],
        [profile({ name: "Another" }), how],
        [profile({ commands: "none", charter: "Another." }), how],
      ] as const) {
        const refused = start();
        yield* Effect.addFinalizer(() => Effect.sync(refused.cleanup));
        const error = yield* refused.starter.moveOne(ID, NEXT, other, options).pipe(Effect.flip);
        expect(error.message).toContain("isn't the profile");
        expect(refused.current()?.profile).toEqual(profileBindingOf(held));
      }
    }),
  );
});
