import type {
  HostedCompanionEvent,
  HostedCompanionOp,
  HostedCompanionResult,
} from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bridgeCompanion, NO_HOSTED_COMPANION } from "./hosted-companion-port.ts";
import { followCompanions } from "./hosted-companions.ts";

const where = { origin: "https://hosted.example.test", workspaceId: "hw-1" };
const KEY = "0b7a4a53-6f0e-4a57-9a52-6f1f3a4b5c6d";

const seen = (text: string, working = false): HostedCompanionResult => ({
  ok: true,
  account: "ada",
  view: {
    name: "Juno",
    figure: "sprout",
    started: true,
    page: where.origin,
    headline: { pose: working ? "working" : "idle", text },
    needs: [],
    now: [],
    next: [],
    finished: [],
  },
  conversation: { working, messages: [], more: false },
});
const offline: HostedCompanionResult = { ok: false, problem: { kind: "offline", text: "No." } };
const signIn: HostedCompanionResult = { ok: false, problem: { kind: "signIn", text: "Again." } };

const listen = (into: string[]) => (event: HostedCompanionEvent) =>
  into.push(event.type === "seen" ? event.view.headline.text : event.problem.kind);

const setup = (first: HostedCompanionResult) => {
  const state = { answer: first };
  const asked: HostedCompanionOp[] = [];
  const followed = followCompanions({
    ask: async (op) => {
      asked.push(op);
      return op.op === "send" ? { ok: true, sent: true } : state.answer;
    },
  });
  const events: string[] = [];
  return { state, asked, followed, events };
};
const reads = (asked: readonly HostedCompanionOp[]) =>
  asked.filter((op) => op.op === "read").length;

describe("following a hosted companion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells its watchers only what changed, sharing one read, and stops when no one watches", async () => {
    const { state, asked, followed, events } = setup(seen("Idle"));
    const other: string[] = [];
    const end = followed.watch(where, listen(events));
    await vi.advanceTimersByTimeAsync(0);
    const endOther = followed.watch(where, listen(other));
    expect([events, other]).toEqual([["Idle"], ["Idle"]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual(["Idle"]);
    expect(reads(asked)).toBe(2);
    state.answer = seen("Done");
    await vi.advanceTimersByTimeAsync(10_000);
    expect([events, other]).toEqual([
      ["Idle", "Done"],
      ["Idle", "Done"],
    ]);
    end();
    endOther();
    const before = reads(asked);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads(asked)).toBe(before);
  });

  it("reads often while it works or was just written to, and seldom at rest", async () => {
    const { state, asked, followed, events } = setup(seen("Working", true));
    followed.watch(where, listen(events));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads(asked)).toBe(6);
    state.answer = seen("Idle");
    await vi.advanceTimersByTimeAsync(2_000);
    const rested = reads(asked);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(reads(asked)).toBe(rested);
    expect(await followed.send({ ...where, account: "ada", key: KEY, text: "Go" })).toBeUndefined();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(reads(asked)).toBe(rested + 3);
    followed.close();
  });

  it("lets one missed read pass, then says so, reads less often, and recovers", async () => {
    const { state, asked, followed, events } = setup(seen("Idle"));
    followed.watch(where, listen(events));
    await vi.advanceTimersByTimeAsync(0);
    state.answer = offline;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual(["Idle"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual(["Idle", "offline"]);
    const before = reads(asked);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(reads(asked)).toBe(before);
    state.answer = seen("Idle");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events).toEqual(["Idle", "offline", "Idle"]);
    followed.close();
  });

  it("says at once that the sign-in ended, and shows the companion soon after a new one", async () => {
    const { state, followed, events } = setup(signIn);
    followed.watch(where, listen(events));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(events).toEqual(["signIn"]);
    state.answer = offline;
    await vi.advanceTimersByTimeAsync(3_000);
    state.answer = seen("Idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual(["signIn", "Idle"]);
    state.answer = signIn;
    await vi.advanceTimersByTimeAsync(10_000);
    state.answer = seen("Back");
    followed.watch(where, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["signIn", "Idle", "signIn", "Back"]);
    followed.close();
  });
});

describe("the desktop app's port", () => {
  it("matches answers by id, drops what it can't read, and gives up in time", async () => {
    vi.useFakeTimers();
    let deliver: (event: { data: unknown }) => void = vi.fn();
    const posted: Array<Record<string, unknown>> = [];
    const port = bridgeCompanion({
      postMessage: (message) => posted.push(message as Record<string, unknown>),
      on: (_event, listener) => {
        deliver = listener;
      },
    });
    const read = port.ask({ op: "read", ...where });
    const id = posted[0]?.["id"];
    deliver({ data: { type: "companion.response", id: "other", result: seen("Wrong") } });
    deliver({ data: { type: "companion.response", id, result: { ok: true, view: {} } } });
    deliver({ data: { type: "companion.response", id, result: seen("Idle") } });
    expect(await read).toEqual(seen("Idle"));
    const lost = port.ask({ op: "targets" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await lost).toMatchObject({ ok: false, problem: { kind: "offline" } });
    vi.useRealTimers();
  });

  it("offers nothing without the app", async () => {
    expect(await NO_HOSTED_COMPANION.ask({ op: "targets" })).toEqual({ ok: true, targets: [] });
    expect(await NO_HOSTED_COMPANION.ask({ op: "read", ...where })).toMatchObject({ ok: false });
  });
});
