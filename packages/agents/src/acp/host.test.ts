import { describe, expect, it } from "@effect/vitest";
import type { AgentModel } from "@gram/contracts";
import * as Effect from "effect/Effect";

import type { AcpAgentSpec, AcpHostConfig } from "./agent.ts";
import { makeAcpHost } from "./host.ts";

/** Only what the host's model list reads: no agent process is started. */
const SPEC = { kind: "antigravity", name: "Test agent" } as AcpAgentSpec;

describe("an ACP host's model list", () => {
  it.effect("is kept between asks, and listed again once Re-check reloads the config", () =>
    Effect.gen(function* () {
      let listed = 0;
      const host = makeAcpHost({} as AcpHostConfig, SPEC, {
        listModels: Effect.sync((): ReadonlyArray<AgentModel> => {
          listed++;
          return [{ id: `model-${listed}`, displayName: "Model", supportsEffort: false }];
        }),
      });
      const ids = host.listModels().pipe(Effect.map((models) => models.map((model) => model.id)));
      expect(yield* ids).toEqual(["model-1"]);
      expect(yield* ids).toEqual(["model-1"]);
      yield* host.reloadConfig!(undefined);
      expect(yield* ids).toEqual(["model-2"]);
      expect(listed).toBe(2);
    }),
  );
});
