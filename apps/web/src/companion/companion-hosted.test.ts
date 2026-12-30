import type { HostedCompanionMessage, HostedCompanionView } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  cameFrom,
  hostedChoice,
  hostedEndings,
  hostedMood,
  hostedNeeds,
  hostedOfChoice,
  hostedTool,
  hostedWorking,
  readHosted,
  stillSending,
  UNSEEN,
  workGroups,
  type HostedSeen,
} from "./companion-hosted";

const target = {
  origin: "https://hosted.example.com",
  server: "Example",
  workspaceId: "hw-1",
  workspace: "Acme",
  organisation: "Acme Inc",
};
const pick = {
  origin: target.origin,
  workspaceId: "hw-1",
  server: "Example",
  workspace: "Acme",
};
const view = (change: Partial<HostedCompanionView> = {}): HostedCompanionView => ({
  name: "Juno",
  figure: "sprout",
  started: true,
  page: `${target.origin}/w/hw-1/companion`,
  headline: { pose: "idle", text: "Nothing needs you" },
  needs: [],
  now: [],
  next: [],
  finished: [],
  ...change,
});
const seen = (change: Partial<HostedSeen> = {}): HostedSeen => ({
  ...UNSEEN,
  view: view(),
  ...change,
});
const own = (id: string, text: string): HostedCompanionMessage => ({
  id,
  role: "user",
  at: "2026-10-01T08:00:00.000Z",
  text,
});

describe("picking a hosted companion", () => {
  it("comes back from a menu's choice only while it is in reach, and from storage whole or not at all", () => {
    expect(hostedOfChoice(hostedChoice(target), [target])).toEqual(pick);
    expect(hostedOfChoice(hostedChoice(target), [])).toBeUndefined();
    expect(readHosted({ ...pick, extra: 1 })).toEqual(pick);
    expect(readHosted({ origin: target.origin })).toBeUndefined();
    expect(readHosted("hosted")).toBeUndefined();
  });
});

describe("what the icon says of it", () => {
  it("counts what waits on the person, under an id no other companion shares", () => {
    const needs = hostedNeeds(
      seen({ view: view({ needs: [{ id: "a", kind: "ask", title: "Send invoices" }] }) }),
      pick,
    );
    expect(needs).toMatchObject([
      {
        key: `${hostedChoice(pick)}:a`,
        title: "Send invoices",
        where: "Juno",
        workspace: "Acme",
      },
    ]);
  });

  it("knows no endings before the first read, so old work never pops up as new", () => {
    expect(hostedEndings(UNSEEN, pick)).toBeUndefined();
    const finished = [
      { id: "g", kind: "goal" as const, title: "Books" },
      { id: "t", kind: "task" as const, title: "Receipts", at: "2026-10-01T08:00:00.000Z" },
    ];
    expect(hostedEndings(seen({ view: view({ finished }) }), pick)).toMatchObject([
      { title: "Receipts", phase: "done", at: Date.parse("2026-10-01T08:00:00.000Z") },
    ]);
  });

  it("works while a turn or a task runs, and says why when it can't be read", () => {
    expect(hostedWorking(seen())).toBe(false);
    expect(hostedMood(seen({ working: true }))).toBe("working");
    expect(hostedTool(seen({ working: true }))?.label).toBe("Juno is working");
    const pose = view({ headline: { pose: "working", text: "Matching bank lines" } });
    expect(hostedTool(seen({ view: pose }))?.label).toBe("Matching bank lines");
    expect(hostedMood(seen({ view: view({ headline: { pose: "error", text: "Stuck" } }) }))).toBe(
      "error",
    );
    const problem = { kind: "offline" as const, text: "Can't reach Example." };
    expect(hostedTool(seen({ problem }))).toMatchObject({ label: problem.text, waiting: true });
  });
});

describe("its work", () => {
  it("shows the groups that hold something, a goal's tasks under it, and names a goal shown elsewhere", () => {
    const groups = workGroups(
      view({
        needs: [{ id: "a", kind: "ask", title: "Send invoices", under: "Books", note: "Today" }],
        now: [
          { id: "t1", kind: "task", title: "Match", under: "Books", status: "Working" },
          { id: "t2", kind: "task", title: "Alone" },
          { id: "g", kind: "goal", title: "Books", progress: { done: 1, of: 3 } },
        ],
      }),
    );
    expect(groups.map((group) => group.title)).toEqual(["Needs you", "Working now"]);
    expect(groups[0]?.rows[0]).toMatchObject({ line: "Books · Today", nested: false });
    expect(groups[1]?.rows.map(({ item, nested, edge }) => [item.id, nested, edge])).toEqual([
      ["t2", false, undefined],
      ["g", false, "1 of 3"],
      ["t1", true, "Working"],
    ]);
  });
});

describe("its conversation", () => {
  it("says where a message came from only when it wasn't written on its own page", () => {
    expect(cameFrom(own("1", "Hi"))).toBeUndefined();
    expect(cameFrom({ ...own("1", "Hi"), origin: { kind: "app", name: "Claude" } })).toBe(
      "From Claude",
    );
    expect(
      cameFrom({
        ...own("1", "Hi"),
        origin: { kind: "chat", name: "Books", threadId: "t", by: "assistant" },
      }),
    ).toBe("From the assistant in Books");
  });

  it("settles a sent message by the one that came after it, so the same words twice stay two", () => {
    const first = { account: "ada", key: "k1", text: "Go", before: ["1"] };
    const second = { account: "ada", key: "k2", text: "Go", before: ["1"] };
    const sending = [first, second];
    expect(stillSending(sending, [own("1", "Go")])).toBe(sending);
    expect(stillSending(sending, [own("1", "Go"), own("2", "Go ")])).toEqual([second]);
    expect(stillSending(sending, [own("1", "Go"), own("2", "Go"), own("3", "Go")])).toEqual([]);
  });

  it("settles by its key a message that a new chat took over, which shows no such message", () => {
    const first = { account: "ada", key: "k1", text: "Go", before: ["1"] };
    const second = { account: "ada", key: "k2", text: "Go", before: ["1"] };
    expect(stillSending([first, second], [], ["k1", "other"])).toEqual([second]);
    expect(stillSending([first, second], [own("2", "Go")], ["k2"])).toEqual([]);
  });
});
