import { describe, expect, it } from "@effect/vitest";
import type { HostFeature } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { HOST_FEATURES } from "./protocol.ts";
import { HOST_COPILOT_MISSING } from "./session-gates.ts";
import { codexMachineWith, layer, THREAD } from "./sessions.testing.ts";

const refusedOn = (features: ReadonlyArray<HostFeature>) =>
  Effect.gen(function* () {
    const { onHost, inServer, agent } = yield* codexMachineWith(features, "copilot");
    const error = yield* agent
      .open({ threadId: THREAD, cwd: "/work", model: { agent: "copilot", model: "auto" } })
      .pipe(Effect.scoped, Effect.flip);
    expect(error).toMatchObject({ _tag: "AgentUnavailable", agent: "copilot" });
    expect(error.message).toBe(HOST_COPILOT_MISSING);
    expect(onHost.opened).toEqual([]);
    expect(inServer.opened).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(layer));

describe("a Copilot thread placed on a joined machine", () => {
  it.live("is refused in plain words on this release's host, and nothing opens", () =>
    refusedOn(HOST_FEATURES),
  );

  it.live("is refused the same on a host that claims agent-copilot", () =>
    refusedOn([...HOST_FEATURES, "agent-copilot"]),
  );
});
