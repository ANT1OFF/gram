// @vitest-environment happy-dom
import type { HostId, ThreadSummary, WorkspaceId, WorkspaceState } from "@gram/contracts";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { renderInRouter } from "@/panels/test-utils";
import { useMachines } from "@/stores/machines";
import { useThreadsStore } from "@/stores/threads";

import type { ShellWorkspaceActionProps } from "./contract";
import { useEmbedShell } from "./store";
import { EmbedWorkspaceAction, hostsOf, registeredNames, threadsOf } from "./workspace-action";

const A = "w-a" as WorkspaceId;
const thread = (id: string, workspaceId?: string, hostId?: string) =>
  ({
    thread: {
      id,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      checkout: { kind: "main", path: "/x", ...(hostId === undefined ? {} : { hostId }) },
    },
  }) as unknown as ThreadSummary;
const byId = Object.fromEntries(
  [
    thread("b-worker", "w-b", "m-shared"),
    thread("a-worker", "w-a", "m-a"),
    thread("a-orch", "w-a", "m-shared"),
    thread("solo"),
  ].map((s) => [s.thread.id, s]),
);
const workspaces = [
  { workspace: { id: "w-a", name: "Shop", orchestratorThreadId: "a-orch" } },
  { workspace: { id: "w-b", name: "Docs", orchestratorThreadId: "b-orch" } },
] as unknown as WorkspaceState[];
const Shown = ({ placement, workspace, threads, machines }: ShellWorkspaceActionProps) => (
  <output>{JSON.stringify([placement, workspace, threads, machines])}</output>
);

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
  useMachines.setState({ machines: undefined });
  useEmbedShell.setState({ workspaceAction: undefined });
});

it("tells a workspace's threads, and only machines that no other thread is on", () => {
  expect(threadsOf(byId, A)).toEqual(["a-orch", "a-worker"]);
  expect(hostsOf(byId, A)).toEqual(["m-a"]);
});

it("names a machine as it registered, not as it is shown, and leaves out one not known", () => {
  const machines = [{ id: "m-a", name: "Calm Otter", machineId: "worker-0123456789" }] as never;
  expect(registeredNames(["m-a", "m-gone"] as HostId[], machines)).toEqual(["worker-0123456789"]);
  expect(registeredNames(["m-a"] as HostId[], undefined)).toEqual([]);
});

const drawAt = async (path: string) => {
  useThreadsStore.setState({ byId });
  useEmbedShell.setState({ workspaceAction: Shown });
  const listWorkspaces = vi.fn(async () => workspaces);
  await renderInRouter(<EmbedWorkspaceAction placement="titlebar" />, {
    path,
    api: { listWorkspaces },
  });
  await vi.waitFor(() => expect(listWorkspaces).toHaveResolved());
};

it("draws the app's control on the workspace's own threads", async () => {
  await drawAt("/t/a-worker");
  expect((await screen.findByRole("status")).textContent).toBe(
    JSON.stringify(["titlebar", { id: "w-a", name: "Shop" }, ["a-orch", "a-worker"], []]),
  );
});

it("draws it on the workspace's Memory", async () => {
  await drawAt("/w/w-b/memory");
  expect((await screen.findByRole("status")).textContent).toContain('"Docs"');
});

it.each(["/t/solo", "/usage"])("draws nothing at %s, which is no workspace's", async (path) => {
  await drawAt(path);
  expect(screen.queryByRole("status")).toBeNull();
});
