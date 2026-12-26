import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { commandRequest, gatewayModel, patchRequest } from "./session-fixtures.ts";
import { harness, openSession, take } from "./session-harness.ts";

describe("Codex on a machine that holds its threads", () => {
  it.effect("on a machine that holds its threads, runs auto unasked and still asks to push", () =>
    Effect.gen(function* () {
      const h = harness({ gateReady: true, machineHolds: true });
      const session = yield* openSession({
        model: gatewayModel,
        outwardGate: true,
        permissionMode: "auto",
      }).pipe(Effect.provide(h.layer));
      expect(h.calls[0]?.[1]).toMatchObject({
        approvalPolicy: "untrusted",
        sandbox: "danger-full-access",
        approvalsReviewer: "user",
      });
      h.push(commandRequest(0, "bun test"));
      h.push(patchRequest(1));
      h.push(commandRequest(2, "git push origin HEAD:main"));
      expect(h.responses).toEqual([
        [0, { decision: "accept" }],
        [1, { decision: "accept" }],
      ]);
      // Auto stays Auto, and a stricter mode asks again.
      yield* session.setMode("auto");
      yield* session.setMode("default");
      h.push(commandRequest(3, "bun test"));
      expect(h.responses).toHaveLength(2);
      const events = yield* take(session, 8).pipe(Effect.map((all) => all.slice(3)));
      expect(events.filter((event) => event.type === "mode")).toEqual([
        { type: "mode", mode: "auto" },
        { type: "mode", mode: "default" },
      ]);
    }),
  );

  it.effect("on such a machine, a read-only session runs plain reads and nothing else", () =>
    Effect.gen(function* () {
      const layers = [
        { name: { type: "user", file: "/no/such/home/config.toml", profile: null }, version: "v" },
      ];
      const h = harness({ machineHolds: true, layers, statuses: [] });
      const session = yield* openSession({ readOnly: true, confineWrites: true }).pipe(
        Effect.provide(h.layer),
      );
      const opened = h.calls.find(([method]) => method === "thread/start")?.[1];
      expect(opened).toMatchObject({
        approvalPolicy: "untrusted",
        sandbox: "danger-full-access",
        approvalsReviewer: "user",
      });
      h.push(commandRequest(0, "cat README.md"));
      h.push(commandRequest(1, "touch README.md"));
      h.push(patchRequest(2));
      expect(h.responses).toEqual([[0, { decision: "accept" }]]);
      // Refused, each goes back to the model and the turn goes on: `cancel` would end it.
      const asked = (yield* take(session, 5)).filter((event) => event.type === "request");
      expect(asked).toHaveLength(2);
      for (const { request } of asked)
        yield* session.respond(request.id, { kind: "approval", decision: "deny", scope: "once" });
      expect(h.responses.slice(1)).toEqual([
        [1, { decision: "decline" }],
        [2, { decision: "decline" }],
      ]);

      // Where Codex doesn't say which rules it loads, and anywhere else, its own sandbox stays.
      for (const other of [{ machineHolds: true, layers: null }, { layers }]) {
        const kept = harness({ ...other, statuses: [] });
        yield* openSession({ readOnly: true, confineWrites: true }).pipe(
          Effect.provide(kept.layer),
        );
        expect(kept.calls.find(([method]) => method === "thread/start")?.[1]).toMatchObject({
          approvalPolicy: "never",
          sandbox: "read-only",
        });
      }
    }),
  );
});
