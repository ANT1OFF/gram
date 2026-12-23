// @vitest-environment happy-dom
import {
  AWAITED_HOST_ID,
  HostId,
  type MachineState,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EMPTY_SHELL, useEmbedShell } from "@/embed/store";
import { friendlyName } from "@/lib/machine-names";
import { renderInRouter } from "@/panels/test-utils";
import { useMachines } from "@/stores/machines";

import { MachineChip } from "./machine-chip";

const HOSTED = HostId.make("m-0123456789abcdef01234567");
const OWN = HostId.make("m-89abcdef0123456701234567");
const ID = "host_7k2m9q4xvb1dhr8cz0ne";

const thread = (hostId: HostId, awaitingMachine?: Thread["awaitingMachine"]) =>
  ({
    id: "t" as ThreadId,
    checkout: { kind: "worktree", path: "/work/app", hostId },
    ...(awaitingMachine === undefined ? {} : { awaitingMachine }),
    createdAt: 1,
  }) as unknown as Thread;

const hosted = (over: Partial<MachineState> = { onlineSince: 1 }): MachineState => ({
  id: HOSTED,
  name: ID,
  kind: "provisioned",
  ...over,
});

const draw = (of: Thread) => renderInRouter(<MachineChip thread={of} />, { api: {} });

beforeEach(() => useEmbedShell.setState(EMPTY_SHELL));
afterEach(() => {
  cleanup();
  useMachines.setState({ machines: undefined });
});

describe("the top bar's machine", () => {
  it("names nothing for a hosted machine that runs, and keeps the folder", async () => {
    useMachines.getState().replace([hosted()]);
    await draw(thread(HOSTED));
    expect(await screen.findByTestId("pane-machine-folder")).toBeTruthy();
    expect(screen.queryByTestId("pane-machine")).toBeNull();
    expect(document.body.textContent).not.toContain(ID);
  });

  it.each([
    ["starting", { starting: 1 }],
    ["failed", { provider: { phase: "failed", at: 1 } }],
    ["offline", { offline: { kind: "lost", at: 1 } }],
  ] as const)("says a hosted machine is %s, without naming it", async (state, over) => {
    useMachines.getState().replace([hosted(over)]);
    await draw(thread(HOSTED));
    const chip = await screen.findByTestId("pane-machine");
    expect(chip.dataset["machineState"]).toBe(state);
    expect(chip.textContent).toBe(`machine${state}`);
    expect(chip.getAttribute("aria-label")).toBe(
      `Runs on ${friendlyName(ID)} in /work/app, ${state}`,
    );
  });

  it("says a thread's first machine is starting or that none came", async () => {
    await draw(thread(AWAITED_HOST_ID, { since: 1 }));
    expect((await screen.findByTestId("pane-machine")).textContent).toBe("machine starting");
    cleanup();
    await draw(thread(AWAITED_HOST_ID, { since: 1, failed: { at: 2, message: "No capacity." } }));
    expect((await screen.findByTestId("pane-machine")).textContent).toBe("no machine");
  });

  it("keeps the name of a machine a person joined", async () => {
    useMachines
      .getState()
      .replace([{ id: OWN, name: "Johans-MacBook", kind: "joined", onlineSince: 1 }]);
    await draw(thread(OWN));
    expect((await screen.findByTestId("pane-machine")).textContent).toBe("Johans-MacBook");
  });
});
