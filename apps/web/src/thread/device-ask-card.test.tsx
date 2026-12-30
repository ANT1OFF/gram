// @vitest-environment happy-dom
import type { ApprovalRequest, RequestId, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";

import { deviceOutcome } from "./device-call";
import { ApprovalCard, CompactRequestCards } from "./request-cards";
import { ToolCard } from "./tool-cards";

const T = "t1" as ThreadId;
const WHERE = "Allow it on your Mac, which shows exactly what is asked. Here you can only say no.";
const request = (place = true, name?: string): ApprovalRequest => ({
  kind: "approval",
  id: "a1" as RequestId,
  shown: "s1",
  toolName: "mcp__gram__device_run",
  displayName: "Run a command",
  title: "Run a command on your Mac?",
  input: { command: "npm test", folder: "site" },
  description: "To check the build",
  allowWithheld: WHERE,
  onDevice: {
    requestId: "r1",
    place,
    person: "ada",
    machine: "Mac",
    ...(name === undefined ? {} : { name }),
  },
  suggestions: [],
  scopes: ["once"],
});

const drawn = async (
  options: { site?: number | null; place?: boolean; small?: boolean; name?: string } = {},
) => {
  const respond = vi.fn(async (..._answer: unknown[]) => {});
  const place = vi.fn(async () => options.site ?? null);
  vi.stubGlobal(
    "gramHostedSite",
    options.site === undefined
      ? undefined
      : { asks: { keys: "mod+shift+j", keepsPlaces: () => {}, place, onTall: () => () => {} } },
  );
  const card = <ApprovalCard threadId={T} request={request(options.place, options.name)} active />;
  render(
    <ApiProvider api={{ respond } as unknown as Api}>
      {options.small ? <CompactRequestCards>{card}</CompactRequestCards> : card}
    </ApiProvider>,
  );
  const shown = await screen.findByTestId("approval-card");
  return { respond, place, shown };
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useEmbedShell.setState(EMPTY_SHELL);
});

describe("what a person's computer asks, in the chat", () => {
  it.each([
    ["a browser or a phone", {}],
    ["another computer's app", { site: null }],
    ["an app too old to draw it", { site: 200, place: false }],
    ["a small card", { site: 200, small: true }],
  ])("shows it, where to allow it and a no alone, in %s", async (_where, options) => {
    const { respond } = await drawn(options);
    await waitFor(() => expect(screen.getByTestId("device-ask-where").textContent).toBe(WHERE));
    const { textContent } = screen.getByTestId("approval-card");
    for (const said of ["Your Mac is asking", "npm test", "site", "“To check the build”"])
      expect(textContent).toContain(said);
    expect(screen.queryByTestId("approval-allow")).toBeNull();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Don't run",
    ]);
    fireEvent.click(screen.getByTestId("approval-deny"));
    await waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(respond.mock.calls[0])).toContain('"deny"');
  });

  it("is somebody else's to whoever isn't the person whose computer it is", async () => {
    useEmbedShell.setState({ signedInAs: "bo" });
    const { place } = await drawn({ site: 240 });
    await waitFor(() => expect(screen.getByTestId("device-ask-where")).toBeTruthy());
    const { textContent } = screen.getByTestId("approval-card");
    expect(textContent).toContain("Another person's Mac is asking");
    expect(textContent).toContain("Only the person whose computer it is can answer.");
    expect(textContent).not.toMatch(/your Mac/i);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(place).not.toHaveBeenCalled();
  });

  it("names the computer, for a person who has several", async () => {
    useEmbedShell.setState({ signedInAs: "ada" });
    await drawn({ site: null, name: "Studio" });
    await waitFor(() => expect(screen.getByTestId("approval-deny")).toBeTruthy());
    expect(screen.getByTestId("approval-card").textContent).toContain(
      "Your Mac “Studio” is asking",
    );
  });

  it("is an empty place in the app of the computer that asks, which never names the command", async () => {
    const { shown } = await drawn({ site: 240 });
    await waitFor(() => expect(shown.style.height).toBe("240px"));
    expect(shown.textContent).toContain("This Mac is asking");
    expect(shown.textContent).not.toContain("npm test");
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

const part = (output: unknown) => ({
  type: "dynamic-tool" as const,
  toolName: "mcp__gram__device_run",
  toolCallId: "c1",
  state: "output-available" as const,
  input: { command: "npm test", reason: "To check" },
  output: [{ type: "text", text: JSON.stringify({ machine: "Mac", ...(output as object) }) }],
});

const row = (shown: unknown) => (
  <ToolCard
    part={shown as never}
    subagents={new Map()}
    subagentUsage={new Map()}
    streamingIds={new Set()}
    renderSubagent={() => null}
  />
);

describe("how it went, as the call's own line", () => {
  it.each([
    [{ allowed: "once", exitCode: 0 }, "Allowed once on your Mac", "finished", true],
    [{ allowed: "hour", exitCode: 1 }, "Allowed for 1 hour on your Mac", "ended with 1", true],
    [
      { allowed: "always", timedOut: true },
      "Always allowed on your Mac",
      "stopped at its time limit",
      true,
    ],
    [{ allowed: "beforehand", exitCode: 0 }, "Done without asking on your Mac", "finished", false],
    [{ refused: "not-allowed-by-person" }, "You said no", undefined, true, "denied"],
    [{ refused: "not-answered" }, "Not answered in time", undefined, true, "cancelled"],
    [
      { refused: "away", asked: true },
      "Your Mac went offline before you answered",
      undefined,
      true,
      "cancelled",
    ],
    [
      { refused: "cut-off", asked: true, machine: "Mac" },
      "The connection to your Mac ended",
      undefined,
      true,
      "cancelled",
    ],
    [
      { refused: "turn-changed", asked: true },
      "Taken back before you answered",
      undefined,
      true,
      "cancelled",
    ],
  ])("%j reads %s", (output, label, ended, asked, phase?: string) => {
    expect(deviceOutcome(part(output) as never)).toEqual({
      label,
      asked,
      ...(ended === undefined ? {} : { ended }),
      ...(phase === undefined ? {} : { phase }),
    });
  });

  it("says nothing it doesn't know, and nothing of another tool", () => {
    expect(deviceOutcome(part({ refused: "away" }) as never)).toBeUndefined();
    expect(deviceOutcome(part({ exitCode: 0 }) as never)).toBeUndefined();
    const other = { ...part({ allowed: "once" }), toolName: "mcp__gram__wrap_up" };
    expect(deviceOutcome(other as never)).toBeUndefined();
  });

  it("is said once to a screen reader that was there while it waited", () => {
    const answered = part({ allowed: "once", exitCode: 0 });
    const { output: _, ...waits } = answered;
    const { rerender, unmount } = render(row({ ...waits, state: "input-available" }));
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    rerender(row(answered));
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Allowed once on your Mac, finished");
    unmount();
    render(row(answered));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("isn't marked as done where the person said no", () => {
    render(row(part({ refused: "not-allowed-by-person" })));
    expect(screen.queryByTitle("Done")).toBeNull();
    expect(screen.getByTitle("Denied")).toBeTruthy();
  });

  it("stays in the chat with the command", () => {
    render(row(part({ allowed: "once", exitCode: 0 })));
    const line = screen.getByTestId("tool-card").textContent;
    for (const said of ["Allowed once on your Mac", "npm test", "finished"])
      expect(line).toContain(said);
  });
});
