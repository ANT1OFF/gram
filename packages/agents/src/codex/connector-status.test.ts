import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { harness, openSession } from "./session-harness.ts";

const connected = { runtimeStatus: "connected", toolsError: null, pluginId: "computer-use@openai" };

describe("a Codex thread's status of named servers", () => {
  it.effect("asks for each alone, so Codex opens no connection to any other", () =>
    Effect.gen(function* () {
      const h = harness({ statuses: [] });
      const session = yield* openSession().pipe(Effect.provide(h.layer));
      h.calls.length = 0;
      expect(yield* session.connectors!.statusOf!(["cua_repl", "computer-use"])).toEqual([]);
      expect(h.calls).toEqual(
        ["cua_repl", "computer-use"].map((serverName) => [
          "mcpServerStatus/list",
          { threadId: "thr_1", serverName, detail: "toolsAndAuthOnly" },
        ]),
      );
    }),
  );

  it.effect("reads a server as the whole list does", () =>
    Effect.gen(function* () {
      const h = harness({ statuses: [{ name: "cua_repl", ...connected }] });
      const session = yield* openSession().pipe(Effect.provide(h.layer));
      const named = yield* session.connectors!.statusOf!(["cua_repl"]);
      expect(named).toMatchObject([{ name: "cua_repl", status: "connected" }]);
      expect(named).toEqual(yield* session.connectors!.status);
    }),
  );

  it.effect("isn't offered on a Codex that would list every server anyway", () =>
    Effect.gen(function* () {
      const h = harness({ cliVersion: "0.158.0" });
      const session = yield* openSession().pipe(Effect.provide(h.layer));
      expect(session.connectors).not.toHaveProperty("statusOf");
    }),
  );
});
