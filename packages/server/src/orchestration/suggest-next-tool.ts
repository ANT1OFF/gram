import { NEXT_ITEMS_LOW, NEXT_ITEMS_MAX, NextItem } from "@gram/contracts";
import * as Schema from "effect/Schema";
import { defineAppTool } from "../app-tools/definition.ts";
import type { OrchestrationShape } from "./service/shape.ts";

/** `suggest_next`: the pieces of work an orchestrator has ready for the user to start. */
export const suggestNextTool = (orchestration: Pick<OrchestrationShape, "suggestNextAs">) =>
  defineAppTool({
    descriptor: {
      name: "suggest_next",
      class: "self",
      description: `Set What's next: the pieces of work ready for the user to start with one press, on the project's page. Pass the whole list each time, best first, ${NEXT_ITEMS_LOW} to ${NEXT_ITEMS_MAX} of them; what you leave out goes, and an empty list clears it. Each is worth doing now, could be briefed as it stands, and isn't under way or waiting on the user already. \`title\` starts with the verb and names what the user gets ("Search every project at once"). \`why\` is a sentence or two on what it gives them and where it comes from (what they said, what you saw). \`size\`: \`small\` is one worker and a small pull request, \`large\` several. \`clashes\`: running work it would collide with, and what to do about it. \`needs\`: what only the user can give first (access, a key, a decision). Leave both out when there is nothing to say. Suggest what follows from their goals, never filler: a shorter list is better than a padded one.`,
    },
    audience: ["orchestrator"],
    input: Schema.Struct({
      items: Schema.Array(NextItem).check(Schema.isMaxLength(NEXT_ITEMS_MAX)),
    }),
    handle: (caller, input) => orchestration.suggestNextAs(caller, input.items),
  });
