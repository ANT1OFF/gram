// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, type ServerEvent } from "@gram/contracts";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMockApi } from "@/api/mock";
import { useWorkspacesQuery } from "@/orchestration/use-orchestration";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useThreadsStore } from "@/stores/threads";

import { useBeforeSetup, useWelcome } from "./welcome-state";

type Snapshot = Extract<ServerEvent, { type: "threads.snapshot" }>;

function Probe() {
  const { settled } = useWorkspacesQuery();
  return (
    <output data-testid="probe">{`${settled ? "settled" : "pending"} ${useBeforeSetup()}`}</output>
  );
}

const probe = () => screen.getByTestId("probe").textContent;

/** The mock's opening snapshot, with its threads or none. */
async function snapshot(withThreads: boolean): Promise<Snapshot> {
  const api = createMockApi({ speed: 0, autoplay: false });
  const abort = new AbortController();
  for await (const event of api.events(abort.signal)) {
    if (event.type !== "threads.snapshot") continue;
    abort.abort();
    return withThreads ? event : { ...event, threads: [] };
  }
  throw new Error("no snapshot");
}

beforeEach(() => {
  useWelcome.setState({ open: undefined });
  useServerSettings.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      onboarding: { ...DEFAULT_SETTINGS.onboarding, welcomeSeen: false },
    },
  });
  useThreadsStore.setState({ ready: false, byId: {}, meta: {}, runtime: {} });
});

afterEach(() => {
  cleanup();
  useWelcome.setState({ open: undefined });
  useServerSettings.setState({ settings: undefined });
  useThreadsStore.setState({ ready: false, byId: {}, meta: {}, runtime: {} });
});

describe("useBeforeSetup on a first run with no workspace", () => {
  // What it guards (the titlebar's companion button and usage meter) shows while the app boots.
  // Saying "before setup" once the workspaces are in but before the threads are would hide it,
  // and the snapshot's threads would bring it back: the button blinks off and on.
  it("says nothing until the thread snapshot is in, then holds once there are threads", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    const withThreads = await snapshot(true);
    await renderInRouter(<Probe />, { api: { ...api, listWorkspaces: async () => [] } });

    await waitFor(() => expect(probe()).toBe("settled false"));
    act(() => useThreadsStore.getState().applyEvent(withThreads));
    expect(probe()).toBe("settled false");
  });

  it("says before setup once the snapshot is in with no threads", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    const empty = await snapshot(false);
    await renderInRouter(<Probe />, { api: { ...api, listWorkspaces: async () => [] } });

    await waitFor(() => expect(probe()).toBe("settled false"));
    act(() => useThreadsStore.getState().applyEvent(empty));
    expect(probe()).toBe("settled true");
  });
});
