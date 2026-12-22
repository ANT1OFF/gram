import type { GramUIMessage } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import {
  focusChoice,
  focusInstructions,
  focusOfChoice,
  itemSections,
  latestOpenItems,
  readFocuses,
  readFocusSource,
  refreshAsk,
  withoutFocusControl,
} from "./companion-focus";
import { isStale } from "./companion-focus-thread";
import { textOf } from "./companion-model";
import { applyChoice, currentChoice, workspaceChoices } from "./companion-workspace";

const call = (input: unknown, body = JSON.stringify(input)): GramUIMessage["parts"][number] => ({
  type: "text",
  text: `Done.\n\n\`\`\`open-items\n${body}\n\`\`\``,
});

const said = (id: string, role: "user" | "assistant", text: string) =>
  ({ id, role, parts: [{ type: "text", text }] }) as GramUIMessage;

const message = (id: string, parts: GramUIMessage["parts"]): GramUIMessage => ({
  id,
  role: "assistant",
  parts,
  metadata: { createdAt: 1000 },
});

const items = (title: string) => ({
  source: "Source",
  items: [{ kind: "approval", title, link: "https://example.invalid/a" }],
});

describe("a focus's settings", () => {
  it("keeps a source only when it names an MCP server, one per id", () => {
    expect(readFocusSource({ server: "my server" })).toEqual({
      ok: false,
      why: "Name the MCP server as your agent's config does.",
    });
    expect(readFocusSource({ server: " source ", name: "" })).toEqual({
      ok: true,
      source: { id: "source", name: "source", server: "source" },
    });
    expect(
      readFocuses([
        { server: "source", name: "Source", threadId: "t-1" },
        { server: "source", name: "Again" },
        { server: "" },
        "junk",
      ]),
    ).toEqual([{ id: "source", name: "Source", server: "source", threadId: "t-1" }]);
    expect(readFocuses(undefined)).toEqual([]);
  });

  it("names its server and its read-only rule in the standing instructions, and the person's notes", () => {
    const text = focusInstructions({ id: "s", name: "Source", server: "src", notes: "Mine only." });
    expect(text).toContain("`src` MCP server");
    expect(text).toContain("Read only.");
    expect(text).toContain("Never approve anything for them.");
    expect(text).toContain("`open-items` block");
    expect(text.endsWith("Mine only.")).toBe(true);
  });
});

describe("a focus's chat", () => {
  it("leaves out the standing instructions and refreshes, and keeps the person's words and replies", () => {
    const source = { id: "s", name: "Source", server: "src" };
    const kept = withoutFocusControl([
      said("u1", "user", `${focusInstructions(source)}\n\n${refreshAsk(source)}`),
      said("a1", "assistant", "Three approvals wait."),
      said("u2", "user", refreshAsk(source)),
      said("u3", "user", "Which run failed?"),
    ]);
    expect(kept.map((m) => m.id)).toEqual(["a1", "u3"]);
  });
});

describe("a focus among the companion's choices", () => {
  const workspaces = [{ workspace: { id: "ws-1", name: "gram" } }] as never;
  const focuses = [{ id: "src", name: "Source", server: "src" }];

  it("lists focuses for the tray beside the workspaces, and marks the one turned to", () => {
    expect(workspaceChoices(workspaces, focusChoice("src"), focuses)).toEqual({
      workspaces: [{ id: "ws-1", name: "gram" }],
      focuses: [{ id: "focus:src", name: "Source" }],
      current: "focus:src",
    });
    expect(workspaceChoices(workspaces, "*")).toEqual({
      workspaces: [{ id: "ws-1", name: "gram" }],
      current: "*",
    });
    expect(currentChoice({ all: true, followed: [], target: undefined }, "src")).toBe("focus:src");
    expect(currentChoice({ all: true, followed: [], target: undefined })).toBe("*");
  });

  it("turns to a known focus on a pick, and ignores one it doesn't know", () => {
    const done: string[] = [];
    const act = {
      focus: (id: string) => done.push(`focus ${id}`),
      all: () => done.push("all"),
      workspace: (id: string) => done.push(`workspace ${id}`),
      hosted: (pick: { workspaceId: string }) => done.push(`hosted ${pick.workspaceId}`),
    };
    for (const pick of ["focus:src", "focus:gone", "*", "ws-1", "ws-gone"])
      applyChoice(pick, { workspaces, focuses, hosted: [] }, act);
    expect(done).toEqual(["focus src", "all", "workspace ws-1"]);
    expect(focusOfChoice("ws-1")).toBeUndefined();
  });
});

describe("a focus's open items", () => {
  it("are the latest block that reads as open items, and stay out of the reply's text", () => {
    const messages = [
      message("m1", [call(items("Older"))]),
      message("m2", [call(items("Newest"))]),
      message("m3", [call(items("Cut off"), '{"source": ')]),
      message("m4", [call({ source: "Source", items: [{ kind: "nope", title: "Bad" }] })]),
    ];
    expect(textOf(messages[1]!)).toBe("Done.");
    expect(latestOpenItems(messages)?.items.map((i) => i.title)).toEqual(["Newest"]);
    expect(latestOpenItems(messages)?.messageId).toBe("m2");
    expect(latestOpenItems([])).toBeUndefined();
  });

  it("refuse a link that isn't a web address", () => {
    const shown = latestOpenItems([
      message("m1", [
        call({ source: "S", items: [{ kind: "failed", title: "x", link: "javascript:alert(1)" }] }),
      ]),
    ]);
    expect(shown).toBeUndefined();
  });

  it("group what waits first, and say so when nothing waits", () => {
    expect(
      itemSections([
        { kind: "failed", title: "f" },
        { kind: "waiting", title: "w" },
        { kind: "approval", title: "a" },
      ]).map((s) => [s.title, s.items.map((i) => i.title)]),
    ).toEqual([
      ["Waiting on you", ["w", "a"]],
      ["Failed", ["f"]],
    ]);
    expect(itemSections([]).map((s) => s.title)).toEqual(["Waiting on you"]);
  });

  it("are read again when none are shown or they are older than a quarter hour", () => {
    const shown = { items: { source: "S", items: [], messageId: "m" }, readAt: 0 };
    expect(isStale({ items: undefined, readAt: undefined }, 0)).toBe(true);
    expect(isStale(shown, 14 * 60_000)).toBe(false);
    expect(isStale(shown, 15 * 60_000)).toBe(true);
  });
});
