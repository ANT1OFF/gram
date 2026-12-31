// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { AnyToolPart } from "./parts";
import { SubagentGroup, ToolGroup, TurnFoldRow } from "./tool-group";
import { revealCard } from "./transcript";

const tool = (id: string, name: string, input: object, state: AnyToolPart["state"]) =>
  ({ type: `tool-${name}`, toolCallId: id, state, input, output: "" }) as AnyToolPart;

const card = {
  subagents: new Map(),
  subagentUsage: new Map(),
  streamingIds: new Set<string>(),
  renderSubagent: () => null,
};

afterEach(cleanup);

const agent = (id: string, description: string, state: AnyToolPart["state"]) =>
  tool(id, "Agent", { description, prompt: "p" }, state);

describe("SubagentGroup", () => {
  it("hides them all behind one closed bar, and lists them closed under it", () => {
    const calls = [
      agent("a", "Read the docs", "output-available"),
      agent("b", "Check the tests", "input-available"),
      agent("c", "Find the caller", "output-error"),
    ];
    render(<SubagentGroup calls={calls} {...card} />);
    const bar = screen.getByRole("button", { name: /3 subagents/ });
    expect(bar.getAttribute("aria-expanded")).toBe("false");
    expect(bar.textContent).toContain("1 running");
    expect(bar.textContent).toContain("1 failed");
    expect(screen.queryByTestId("tool-card")).toBeNull();

    fireEvent.click(bar);
    expect(screen.getAllByTestId("tool-card")).toHaveLength(3);
    const first = screen.getByRole("button", { name: /Read the docs/ });
    expect(first.getAttribute("aria-expanded")).toBe("false");
  });

  it("says what an only one is for, and opens to its open card", () => {
    render(<SubagentGroup calls={[agent("a", "Read the docs", "output-available")]} {...card} />);
    const bar = screen.getByRole("button", { name: /1 subagent/ });
    expect(bar.textContent).toContain("Read the docs");
    expect(bar.textContent).not.toMatch(/running/i);
    fireEvent.click(bar);
    const only = within(screen.getByTestId("tool-card")).getByRole("button");
    expect(only.getAttribute("aria-expanded")).toBe("true");
  });

  it("counts one left in the background for as long as its transcript streams", () => {
    const launched = {
      ...agent("a", "Read the docs", "output-available"),
      output: { status: "async_launched" },
    } as AnyToolPart;
    const subagents = new Map([["a", [{ id: "m1", role: "assistant", parts: [] }]]]) as never;
    const group = (streaming: string[]) => (
      <SubagentGroup
        calls={[launched]}
        {...card}
        subagents={subagents}
        streamingIds={new Set(streaming)}
      />
    );
    const { rerender } = render(group(["m1"]));
    expect(screen.getByRole("button").textContent).toContain("Running");
    rerender(group([]));
    expect(screen.getByRole("button").textContent).not.toContain("Running");
  });

  it("starts open and says it waits, not that it runs, while one needs an approval", () => {
    render(<SubagentGroup calls={[agent("a", "Read the docs", "approval-requested")]} {...card} />);
    const bar = screen.getAllByRole("button")[0]!;
    expect(bar.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(bar);
    expect(bar.textContent).toContain("Waiting for your approval");
    expect(bar.textContent).not.toContain("Running");
  });

  it("opens on the way to a card in it", () => {
    const calls = [
      agent("a", "Read the docs", "input-available"),
      agent("b", "Test", "input-available"),
    ];
    const { container } = render(<SubagentGroup calls={calls} {...card} />);
    const step = () => {
      let done: boolean | undefined;
      act(() => {
        done = revealCard(container, ["b"]);
      });
      return done;
    };
    expect([step(), step(), step()]).toEqual([false, false, true]);
    const second = screen.getByRole("button", { name: /Test/ });
    expect(document.activeElement).toBe(second);
    expect(second.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: /2 subagents/ }));
    expect([step(), step()]).toEqual([false, true]);
  });
});

describe("ToolGroup", () => {
  it("folds a finished run into its summary and opens to the cards", () => {
    const run = [
      tool("a", "Bash", { command: "pnpm test" }, "output-available"),
      tool("b", "Read", { file_path: "/repo/a.ts" }, "output-available"),
    ];
    render(<ToolGroup run={run} {...card} />);
    const toggle = screen.getByRole("button", { name: "Ran 1 command, read 1 file" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByTestId("tool-card")).toHaveLength(0);

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId("tool-card")).toHaveLength(2);
  });

  it("names the files a run edited and totals their lines on the closed line", () => {
    const run = [
      tool(
        "a",
        "Edit",
        { file_path: "/repo/a.ts", old_string: "x", new_string: "y\nz" },
        "output-available",
      ),
      tool("b", "Bash", { command: "pnpm test" }, "output-available"),
    ];
    render(<ToolGroup run={run} {...card} />);
    const toggle = screen.getByRole("button");
    expect(toggle.textContent).toBe("Edited a.ts, ran 1 command +2 −1");
    fireEvent.click(toggle);
    expect(screen.getAllByTestId("file-edit")).toHaveLength(1);
    expect(screen.getAllByTestId("tool-card")).toHaveLength(1);
  });

  it("names the step in flight and counts a failure on the closed line", () => {
    const run = [
      tool("a", "Read", { file_path: "/repo/a.ts" }, "output-error"),
      tool(
        "b",
        "Bash",
        { command: "pnpm check", description: "Running the check" },
        "input-available",
      ),
    ];
    render(<ToolGroup run={run} {...card} />);
    expect(screen.getByRole("button").textContent).toBe("Running the check…· 1 failed");
  });

  it("keeps a memory change as one of its rows, opening to the diff", () => {
    const run = [
      tool("a", "mcp__gram__memory_edit", { path: "decisions.md" }, "output-available"),
      {
        type: "data-memory-write",
        id: "m",
        data: {
          path: "decisions.md",
          action: "write",
          before: "- keep\n- old\n",
          after: "- keep\n- new\n",
          bytes: 2048,
        },
      } as const,
      tool("b", "Bash", { command: "pnpm test" }, "output-available"),
    ];
    render(<ToolGroup run={run} {...card} />);
    const toggle = screen.getByRole("button", { name: "Updated memory, ran 1 command" });
    expect(screen.queryByTestId("memory-write")).toBeNull();

    fireEvent.click(toggle);
    const row = screen.getByTestId("memory-write");
    expect(row.textContent).toBe("Updated memory· decisions.md· 2.0 KB+1 −1");
    fireEvent.click(within(row).getByRole("button"));
    expect(screen.getByTestId("memory-diff").textContent).toContain("+ - new");
  });

  it("starts open while a call waits for approval", () => {
    const run = [
      tool("a", "Read", { file_path: "/repo/a.ts" }, "output-available"),
      tool("b", "Bash", { command: "git push" }, "approval-requested"),
    ];
    render(<ToolGroup run={run} {...card} />);
    expect(screen.getAllByTestId("tool-card")).toHaveLength(2);
  });
});

describe("TurnFoldRow", () => {
  const turn = { state: "failed", startedAt: 0, endedAt: 161_000, tools: 4, failed: 1 } as const;

  it("counts failures on the closed line and says when it's open", () => {
    const toggled: string[] = [];
    render(<TurnFoldRow turn={turn} open={false} onToggle={() => toggled.push("toggle")} />);
    const row = screen.getByTestId("turn-fold");
    expect(row.textContent).toBe("Failed after 2m 41s · 4 tools· 1 failed");
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    expect(toggled).toEqual(["toggle"]);
  });
});
