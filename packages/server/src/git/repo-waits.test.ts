import { describe, expect, it } from "vitest";
import { ThreadId, type BoundPr, type Thread } from "@gram/contracts/core";
import * as Schema from "effect/Schema";
import type { PrWatch } from "./pr-watches.ts";
import { REPO_WAITS_MAX, repoWaitsOf } from "./repo-waits.ts";

const id = Schema.decodeUnknownSync(ThreadId);
const thread = (name: string, fields: Partial<Thread> = {}): Thread =>
  ({ id: id(name), parked: false, lastActivityAt: 0, ...fields }) as Thread;
const bound = (fields: Partial<BoundPr> = {}): BoundPr => ({
  repo: "acme/web",
  number: 7,
  monitor: false,
  ...fields,
});
const none = () => [];
const open = () => false;

describe("repoWaitsOf", () => {
  it("names what a wake watches, with the kinds that can end it", () => {
    const t = thread("t1");
    const watch: PrWatch = { threadId: t.id, repo: "acme/api", number: 3 };
    const of = (fields: Partial<PrWatch>) =>
      repoWaitsOf([t], () => [{ ...watch, ...fields }], open).map((wait) => wait.kinds);
    expect(of({})).toEqual([["pull_request"]]);
    // A dependency has its reviews read, and only its merge, close or push ends the wait.
    expect(of({ reviews: true })).toEqual([["pull_request"]]);
    expect(of({ endsOn: ["merged", "checksSettled"] })).toEqual([["pull_request", "check"]]);
    expect(of({ endsOn: ["verdict"] })).toEqual([["pull_request", "review", "comment"]]);
  });

  it("names a bound or followed pull request only when something waits on it", () => {
    expect(repoWaitsOf([thread("t1", { boundPr: bound() })], none, open)).toEqual([]);
    const all = ["pull_request", "check", "review", "comment"];
    for (const [fields, kinds] of [
      [{ boundPr: bound({ monitor: true }) }, ["pull_request", "check"]],
      [{ extraPrs: [bound({ reviewMonitor: true })] }, all],
      [
        { boundPr: bound({ mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 0 } }) },
        all,
      ],
      [{ boundPr: bound(), babysit: { phase: "watching" } as Thread["babysit"] }, all],
      [{ boundPr: bound(), babysit: { phase: "done" } as Thread["babysit"] }, undefined],
    ] as ReadonlyArray<[Partial<Thread>, ReadonlyArray<string> | undefined]>) {
      expect(repoWaitsOf([thread("t1", fields)], none, open)).toEqual(
        kinds === undefined ? [] : [{ repo: "acme/web", number: 7, kinds }],
      );
    }
  });

  it("leaves out a parked thread, whose waits hold until it is back", () => {
    const parked = thread("t1", { parked: true, boundPr: bound({ monitor: true }) });
    const watch: PrWatch = { threadId: parked.id, repo: "acme/api", number: 3 };
    expect(repoWaitsOf([parked], () => [watch], open)).toEqual([]);
  });

  it("joins one pull request's waits whatever the repository's case, in a steady order", () => {
    const threads = [
      thread("t1", { boundPr: bound({ number: 9, monitor: true }) }),
      thread("t2", { boundPr: bound({ repo: "Acme/Web", reviewMonitor: true }) }),
      thread("t3", { boundPr: bound({ monitor: true }) }),
    ];
    const waits = repoWaitsOf(threads, none, open);
    expect(waits).toEqual([
      {
        repo: "acme/web",
        number: 7,
        kinds: ["pull_request", "check", "review", "comment"],
      },
      { repo: "acme/web", number: 9, kinds: ["pull_request", "check"] },
    ]);
    expect(repoWaitsOf(threads.toReversed(), none, open)).toEqual(waits);
  });

  it("leaves out a pull request that merged or closed, though its monitor is still on", () => {
    const watched = thread("t1", { boundPr: bound({ monitor: true }) });
    expect(repoWaitsOf([watched], none, (ref) => ref.number === 7)).toEqual([]);
  });

  it("names no more than a scheduler takes, those of the threads last active", () => {
    const threads = Array.from({ length: REPO_WAITS_MAX + 5 }, (_, n) =>
      thread(`t${n}`, {
        lastActivityAt: n,
        boundPr: bound({ number: n + 1, monitor: true }),
      }),
    );
    const numbers = repoWaitsOf(threads, none, open).map((wait) => wait.number);
    expect(numbers).toEqual(Array.from({ length: REPO_WAITS_MAX }, (_, n) => n + 6));
  });
});
