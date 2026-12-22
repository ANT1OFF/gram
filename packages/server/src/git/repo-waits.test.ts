import { describe, expect, it } from "vitest";
import { ThreadId, type BoundPr, type Thread } from "@gram/contracts";
import * as Schema from "effect/Schema";
import type { PrWatch } from "./pr-watches.ts";
import { repoWaitsOf } from "./repo-waits.ts";

const id = Schema.decodeUnknownSync(ThreadId);
const thread = (name: string, fields: Partial<Thread> = {}): Thread =>
  ({ id: id(name), parked: false, ...fields }) as Thread;
const bound = (fields: Partial<BoundPr> = {}): BoundPr => ({
  repo: "acme/web",
  number: 7,
  monitor: false,
  ...fields,
});
const none = () => [];
const unknown = () => undefined;
const branchOf = (ref: { readonly number: number }) => (ref.number === 7 ? "feat/x" : undefined);

describe("repoWaitsOf", () => {
  it("names what a wake watches, with the kinds that can end it", () => {
    const t = thread("t1");
    const watch: PrWatch = { threadId: t.id, repo: "acme/api", number: 3 };
    const of = (fields: Partial<PrWatch>) =>
      repoWaitsOf([t], () => [{ ...watch, ...fields }], unknown).map((wait) => wait.kinds);
    expect(of({})).toEqual([["pull_request"]]);
    // A dependency has its reviews read, and only its merge, close or push ends the wait.
    expect(of({ reviews: true })).toEqual([["pull_request"]]);
    expect(of({ endsOn: ["merged", "checksSettled"] })).toEqual([["pull_request", "check"]]);
    expect(of({ endsOn: ["verdict"] })).toEqual([["pull_request", "review", "comment"]]);
  });

  it("names a bound or followed pull request only when something waits on it", () => {
    expect(repoWaitsOf([thread("t1", { boundPr: bound() })], none, unknown)).toEqual([]);
    const all = ["pull_request", "check", "review", "comment"];
    for (const [fields, kinds] of [
      [{ boundPr: bound({ monitor: true }) }, ["pull_request", "check"]],
      [{ extraPrs: [bound({ reviewMonitor: true })] }, ["pull_request", "review", "comment"]],
      [
        { boundPr: bound({ mergeWhenReady: { method: "squash", allowedBy: "user", setAt: 0 } }) },
        all,
      ],
      [{ boundPr: bound(), babysit: { phase: "watching" } as Thread["babysit"] }, all],
      [{ boundPr: bound(), babysit: { phase: "done" } as Thread["babysit"] }, undefined],
    ] as ReadonlyArray<[Partial<Thread>, ReadonlyArray<string> | undefined]>) {
      expect(repoWaitsOf([thread("t1", fields)], none, unknown)).toEqual(
        kinds === undefined ? [] : [{ repo: "acme/web", number: 7, kinds }],
      );
    }
  });

  it("leaves out a parked thread, whose waits hold until it is back", () => {
    const parked = thread("t1", { parked: true, boundPr: bound({ monitor: true }) });
    const watch: PrWatch = { threadId: parked.id, repo: "acme/api", number: 3 };
    expect(repoWaitsOf([parked], () => [watch], unknown)).toEqual([]);
  });

  it("joins one pull request's waits whatever the repository's case, sorted, with its branch", () => {
    const threads = [
      thread("t1", { boundPr: bound({ number: 9, monitor: true }) }),
      thread("t2", { boundPr: bound({ repo: "Acme/Web", reviewMonitor: true }) }),
      thread("t3", { boundPr: bound({ monitor: true }) }),
    ];
    const waits = repoWaitsOf(threads, none, branchOf);
    expect(waits).toEqual([
      {
        repo: "acme/web",
        number: 7,
        branch: "feat/x",
        kinds: ["pull_request", "check", "review", "comment"],
      },
      { repo: "acme/web", number: 9, kinds: ["pull_request", "check"] },
    ]);
    expect(repoWaitsOf(threads.toReversed(), none, branchOf)).toEqual(waits);
  });
});
