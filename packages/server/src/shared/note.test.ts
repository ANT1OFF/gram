import { HostId, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { sessionFolder } from "./copy-status.ts";
import { sharedFolderNote } from "./note.ts";

const noteOn = async (hostId?: string) => {
  const thread = {
    checkout: { path: "/work", ...(hostId === undefined ? {} : { hostId: HostId.make(hostId) }) },
  } as unknown as Thread;
  const folder = await Effect.runPromise(
    sessionFolder({ forSession: () => Effect.succeed("/shared/ws-1") }, thread),
  );
  return sharedFolderNote(folder!);
};

it("tells a session on another machine of its copy, and one here that this is the first copy", async () => {
  const there = await noteOn("machine-1");
  expect(there).toContain("Shared folder: /shared/ws-1");
  expect(there).toContain("`shared_status` says how far along");
  expect(there).toContain("`<name>.gram-remote`");
  const here = await noteOn();
  expect(here).toContain("the control plane's own copy");
  expect(here).not.toContain("gram-remote");
});

it("reads the same each time a session opens, so the provider's cache of the conversation holds", async () => {
  const [first, later] = [await noteOn("machine-1"), await noteOn("machine-1")];
  expect(later).toBe(first);
  expect(first).not.toMatch(/\d+ files|\d\d:\d\d|MiB/);
});
