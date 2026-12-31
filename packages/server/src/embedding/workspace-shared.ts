import { sharedLimitsProblem, WorkspaceId, WorkspaceShared } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Orchestration } from "../orchestration/service.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { PERSON } from "./thread-messages.ts";

const decodeShared = Schema.decodeUnknownEffect(Schema.NullOr(WorkspaceShared), {
  onExcessProperty: "error",
});

/** Takes whose a workspace is, and the shared project it is part of (`Orchestration.setShared`). */
export const WorkspaceSharedInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    if (orchestration === undefined) return;

    yield* inbound.route("POST", "workspace-shared", (body) =>
      Effect.gen(function* () {
        const workspaceId = body?.["workspaceId"];
        if (typeof workspaceId !== "string" || workspaceId === "")
          return refusal(400, "`workspaceId` is a workspace's id");
        const owner = body?.["owner"];
        if (typeof owner !== "string" || !PERSON.test(owner))
          return refusal(400, "`owner` is the id of the person whose workspace it is");
        const shared = yield* decodeShared(body?.["shared"]);
        const problem = shared === null ? undefined : sharedLimitsProblem(shared.limits);
        if (problem !== undefined) return refusal(400, `\`shared.limits\`: ${problem}`);
        const { applied, narrowed } = yield* orchestration.setShared(
          WorkspaceId.make(workspaceId),
          { owner, shared },
        );
        return answer({ workspaceId, applied: applied ?? null, narrowed });
      }).pipe(
        Effect.catchTags({
          SchemaError: (error) =>
            Effect.succeed(refusal(400, `\`shared\`: ${error.message}`.slice(0, 1000))),
          NotFound: () => Effect.succeed(refusal(404, "there is no such workspace")),
          InvalidState: (error) => Effect.succeed(refusal(409, error.message)),
        }),
      ),
    );
  }),
);
