// @vitest-environment happy-dom
import type { ApprovalRequest, RequestId, ThreadId } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setServerBase } from "@/api/server-base";
import { askOf } from "@/orchestration/ask-model";
import { groupInbox } from "@/orchestration/inbox-model";
import type { NeedsYouItem } from "@/orchestration/needs-you-items";

import {
  answeredInDock,
  asDockItems,
  bringToFront,
  clampOf,
  dismissFront,
  dockKeyOf,
  dockOrder,
  dockTitle,
  goneWhy,
  nextAfter,
  pruneDock,
  receiptStateOf,
  syncDock,
  useDock,
  type DockReceipt,
} from "./companion-dock-model";

const bash = (id: string, input: Record<string, unknown>, shown?: string): ApprovalRequest => ({
  kind: "approval",
  id: id as RequestId,
  toolName: "Bash",
  displayName: "Bash",
  input,
  suggestions: [],
  ...(shown === undefined ? {} : { shown }),
});

/** An approval as the companion's needs list carries it, from `threadId`, asked at `at`. */
const approval = (
  ids: readonly string[],
  at: number,
  input: Record<string, unknown> = { command: `run ${ids.join(" ")}` },
  threadId = "t-worker",
  shown?: string,
): NeedsYouItem => {
  const [group] = groupInbox(
    ids.map((id) => ({
      threadId: threadId as ThreadId,
      title: "Fix login redirect",
      feature: "login",
      request: bash(id, input, shown),
    })),
  );
  const ask = askOf(group!);
  return {
    key: `ask:${ask.key}`,
    ids: ask.ids,
    kind: "approval",
    title: ask.lead,
    command: ask.command,
    where: "Fix login redirect",
    threadId: threadId as ThreadId,
    owned: true,
    at,
    ask,
  };
};

const ALLOW = { label: "Allow once", decision: "allow" } as const;

const allowed = (item: NeedsYouItem) => ({ ...ALLOW, ids: item.ids });

const chat = (createdAt: number) => ({
  ready: true,
  byId: { ["t-chat" as ThreadId]: { thread: { createdAt } } as never },
});

const threadsWith = (waiting: readonly string[]) => ({
  ["t-worker" as ThreadId]: {
    thread: { createdAt: 1 },
    pendingRequests: waiting.map((id) => ({ id })),
  } as never,
});

const keys = (items: readonly NeedsYouItem[]) => new Set(items.map((item) => item.key));

const receipt = (
  over: Partial<DockReceipt> & Pick<DockReceipt, "ids" | "state">,
): Omit<DockReceipt, "key" | "askKey" | "at"> => ({
  label: "Allowed once",
  subject: "run a",
  decision: "allow",
  ...over,
});

describe("a card's identity", () => {
  it("is the same for the same request, and new once the agent puts it up again under its id", () => {
    const first = approval(["a"], 1, { command: "rm -rf build" }, "t-worker", "shown-1");
    expect(dockKeyOf(first)).toBe(
      dockKeyOf(approval(["a"], 1, { command: "rm -rf build" }, "t-worker", "shown-1")),
    );
    const again = approval(["a"], 1, { command: "rm -rf build" }, "t-worker", "shown-2");
    expect(dockKeyOf(again)).not.toBe(dockKeyOf(first));
    expect(first.key).toBe(again.key);
  });

  it("is new when what the request says changes, even with no shown key", () => {
    expect(dockKeyOf(approval(["a"], 1, { command: "rm -rf build" }))).not.toBe(
      dockKeyOf(approval(["a"], 1, { command: "rm -rf dist" })),
    );
  });
});

describe("the dock's order", () => {
  it("keeps the order things came in; a new one joins the end, oldest first", () => {
    const a = approval(["a"], 3);
    const b = approval(["b"], 1);
    const c = approval(["c"], 2);
    expect(dockOrder([], [a, b], undefined)).toEqual([b.key, a.key]);
    expect(dockOrder([b.key, a.key], [c, a, b], b.key)).toEqual([b.key, a.key, c.key]);
  });

  it("keeps the front's place once it is gone, and drops the others that left", () => {
    const a = approval(["a"], 1);
    const b = approval(["b"], 2);
    expect(dockOrder([a.key, b.key], [b], a.key)).toEqual([a.key, b.key]);
    expect(dockOrder([a.key, b.key], [a], a.key)).toEqual([a.key]);
  });

  it("puts a send that failed right after the front, so it is met next", () => {
    const a = approval(["a"], 1);
    const b = approval(["b"], 2);
    const back = approval(["c"], 0);
    expect(dockOrder([a.key, b.key], [a, b, back], a.key, new Set([back.key]))).toEqual([
      a.key,
      back.key,
      b.key,
    ]);
  });

  it("moves on to the next waiting card, else the one before", () => {
    const live = new Set(["a", "c"]);
    expect(nextAfter(["a", "b", "c"], "b", live)).toBe("c");
    expect(nextAfter(["a", "b", "c"], "c", new Set(["a"]))).toBe("a");
    expect(nextAfter(["a"], "a", new Set())).toBeUndefined();
  });
});

describe("the dock's state", () => {
  beforeEach(() => {
    useDock.setState({
      account: "/",
      order: [],
      front: undefined,
      seen: {},
      sentVerb: {},
      receipts: [],
      answered: {},
      lives: {},
      focusIntent: undefined,
    });
  });
  afterEach(() => setServerBase(undefined));

  it("never replaces the card in front when another arrives: only the count grows", () => {
    const first = approval(["a"], 1);
    syncDock([first], new Set());
    expect(useDock.getState().front).toBe(first.key);
    const later = approval(["b"], 0);
    syncDock([later, first], new Set());
    expect(useDock.getState()).toMatchObject({ front: first.key, order: [first.key, later.key] });
  });

  it("keeps a card that stopped waiting in front, as it was, until it is dismissed", () => {
    const gone = approval(["a"], 1);
    const next = approval(["b"], 2);
    syncDock([gone, next], new Set());
    syncDock([next], new Set());
    expect(useDock.getState().front).toBe(gone.key);
    expect(useDock.getState().seen[gone.key]).toBe(gone);
    dismissFront(keys([next]));
    expect(useDock.getState().front).toBe(next.key);
  });

  it("answers once: the next card moves in, a receipt joins, and the answered one never comes back", () => {
    const a = approval(["a"], 1);
    const b = approval(["b"], 2);
    syncDock([a, b], new Set());
    answeredInDock(a.key, keys([a, b]), receipt({ ids: a.ids, state: "held" }), allowed(a));
    expect(useDock.getState().front).toBe(b.key);
    expect(useDock.getState().receipts.map((r) => r.label)).toEqual(["Allowed once"]);
    expect(useDock.getState().sentVerb).toEqual({ [a.key]: { ...ALLOW, ids: ["a"] } });
    // Still listed a moment longer: it is not taken in again.
    syncDock([a, b], new Set());
    expect(useDock.getState().order).toEqual([b.key]);
    // Gone, then back after its send failed: it is met next after the front.
    syncDock([b], new Set());
    syncDock([b, a], new Set([a.key]));
    expect(useDock.getState()).toMatchObject({ front: b.key, order: [b.key, a.key] });
  });

  it("starts afresh for another account, so no key or receipt crosses over", () => {
    const a = approval(["a"], 1);
    syncDock([a], new Set());
    answeredInDock(
      a.key,
      keys([a]),
      receipt({ ids: a.ids, state: "held", label: "Denied", decision: "deny" }),
      { label: "Deny", decision: "deny", ids: a.ids },
    );
    setServerBase("/cells/other/");
    syncDock([], new Set());
    expect(useDock.getState()).toMatchObject({ account: "/cells/other/", receipts: [], order: [] });
  });

  it("takes an ask opened from a drop before the dock has listed it, in the version waiting now", () => {
    const [a, b] = asDockItems([
      approval(["a"], 1),
      approval(["b"], 2, undefined, "t-worker", "s"),
    ]);
    bringToFront("ask:b");
    expect(useDock.getState().front).toBe("ask:b");
    syncDock([a!, b!], new Set());
    expect(useDock.getState().front).toBe(b!.key);
  });

  it("forgets the verb sent for a card once none of its requests waits any more", () => {
    const [a] = asDockItems([approval(["a"], 1)]);
    syncDock([a!], new Set());
    answeredInDock(a!.key, new Set(), receipt({ ids: ["a"], state: "held" }), allowed(a!));
    pruneDock({ ready: true, byId: threadsWith(["a"]) });
    expect(useDock.getState().sentVerb[a!.key]).toBeDefined();
    pruneDock({ ready: true, byId: threadsWith([]) });
    expect(useDock.getState().sentVerb[a!.key]).toBeUndefined();
  });

  it("a request put up again while in front goes stale, and its new version is a card of its own", () => {
    const [old] = asDockItems([approval(["a"], 1, { command: "rm -rf build" }, "t-w", "s-1")]);
    const [again] = asDockItems([approval(["a"], 1, { command: "rm -rf /" }, "t-w", "s-2")]);
    syncDock([old!], new Set());
    syncDock([again!], new Set());
    expect(useDock.getState()).toMatchObject({ front: old!.key, order: [old!.key, again!.key] });
    expect(goneWhy(old!, [again!], "running", true)).toMatch(/changed while it waited/);
    dismissFront(keys([again!]));
    expect(useDock.getState().front).toBe(again!.key);
  });

  it("remembers the verb sent for that version of the card only: one put up again has none", () => {
    const [old] = asDockItems([approval(["a"], 1, { command: "rm -rf build" }, "t-w", "s-1")]);
    const [again] = asDockItems([approval(["a"], 1, { command: "git push -f" }, "t-w", "s-2")]);
    syncDock([old!], new Set());
    answeredInDock(old!.key, keys([old!]), receipt({ ids: ["a"], state: "held" }), allowed(old!));
    syncDock([again!], new Set([again!.key]));
    expect(useDock.getState().sentVerb[old!.key]).toBeDefined();
    expect(useDock.getState().sentVerb[again!.key]).toBeUndefined();
  });

  it("puts an ask opened from a drop in front at once, in its version waiting now", () => {
    const [a, b] = asDockItems([approval(["a"], 1), approval(["b"], 2, undefined, "t-w", "s")]);
    syncDock([a!, b!], new Set());
    bringToFront("ask:b");
    expect(useDock.getState().front).toBe(b!.key);
  });

  it("drops a receipt once its chat is made again under its id", () => {
    const a = approval(["a"], 1);
    syncDock([a], new Set());
    answeredInDock(
      a.key,
      keys([a]),
      receipt({ ids: a.ids, state: "sent", chat: "t-chat" as ThreadId, life: 100 }),
      allowed(a),
    );
    pruneDock(chat(100));
    expect(useDock.getState().receipts).toHaveLength(1);
    pruneDock(chat(300));
    expect(useDock.getState().receipts).toEqual([]);
  });

  it("an answer that settles after the person stepped away leaves the card they are on in front", () => {
    const a = approval(["a"], 1);
    const b = approval(["b"], 2);
    const c = approval(["c"], 3);
    syncDock([a, b, c], new Set());
    bringToFront(c.key);
    answeredInDock(a.key, keys([a, b, c]), receipt({ ids: a.ids, state: "sent" }), allowed(a));
    expect(useDock.getState().front).toBe(c.key);
  });

  it("drops cards and receipts whose thread this window no longer has, as after a new sign-in", () => {
    const a = approval(["a"], 1, undefined, "t-old");
    const b = approval(["b"], 2, undefined, "t-kept");
    syncDock([a, b], new Set());
    answeredInDock(
      b.key,
      keys([a, b]),
      receipt({ ids: b.ids, state: "sent", chat: "t-old" as ThreadId }),
      allowed(b),
    );
    syncDock([], new Set());
    pruneDock({ ready: true, byId: { ["t-kept" as ThreadId]: {} as never } });
    expect(useDock.getState()).toMatchObject({ front: undefined, order: [], receipts: [] });
  });
});

const stack = (over: Partial<Parameters<typeof receiptStateOf>[1]> = {}) => ({
  held: [],
  sent: {},
  problems: {},
  ...over,
});

describe("a receipt's state", () => {
  const held = { state: "held" as const, held: "k", ids: ["a"] };

  it("is held until its hold ends, then sending, then sent", () => {
    expect(receiptStateOf(held, stack({ held: [{ key: "k", ids: ["a"], done: "" }] }))).toBe(
      "held",
    );
    expect(receiptStateOf(held, stack({ sent: { a: true } }))).toBe("sending");
    expect(receiptStateOf({ ...held, state: "sending" }, stack())).toBe("sent");
  });

  it("is taken back when its hold ends without a send", () => {
    expect(receiptStateOf(held, stack())).toBe("undone");
  });

  it("stays failed once failed, and stays sent once sent, whatever is answered after", () => {
    expect(receiptStateOf({ ...held, state: "sending" }, stack({ problems: { a: "x" } }))).toBe(
      "failed",
    );
    const retried = stack({ held: [{ key: "k2", ids: ["a"], done: "" }], sent: { a: true } });
    expect(receiptStateOf({ ...held, state: "failed" }, retried)).toBe("failed");
    expect(receiptStateOf({ ...held, state: "undone" }, retried)).toBe("undone");
    expect(receiptStateOf({ ...held, state: "sent" }, stack({ problems: { a: "x" } }))).toBe(
      "sent",
    );
  });
});

describe("what a card says", () => {
  it("asks the agent's own words, else Run this command?", () => {
    expect(
      dockTitle(approval(["a"], 1, { command: "bun test", description: "Run the tests" })),
    ).toBe("Run the tests?");
    expect(dockTitle(approval(["a"], 1, { command: "bun test" }))).toBe("Run this command?");
  });

  it("clamps a command past four lines and counts them", () => {
    expect(clampOf("a\nb\nc\nd")).toEqual({ lines: 4, clamped: false });
    expect(clampOf(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"))).toEqual({
      lines: 12,
      clamped: true,
    });
  });

  it("says why a card no longer waits: its group changed, its worker stopped, or it was answered", () => {
    const one = approval(["a"], 1);
    const grown = approval(["a", "b"], 1);
    expect(goneWhy(one, [grown], "running", true)).toMatch(/changed while it waited/);
    expect(goneWhy(one, [], "ended", false)).toBe("No longer waiting: Fix login redirect stopped.");
    expect(goneWhy(one, [], undefined, false)).toBe(
      "No longer waiting: Fix login redirect stopped.",
    );
    expect(goneWhy(one, [], "idle", false)).toBe(
      "No longer waiting: it was answered or withdrawn elsewhere.",
    );
  });

  it("never says answered for one that only left this view: it still waits in Gram", () => {
    expect(goneWhy(approval(["a"], 1), [], "running", true)).toBe(
      "Not in this view any more. It still waits in Gram.",
    );
  });
});
