import { OPEN_ITEMS_MAX, OPEN_ITEMS_TOOL, OpenItemsInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { defineAppTool } from "./definition.ts";

/**
 * `set_open_items`: a connected source's open items, read with that source's own tools, for the
 * person's glance views. The call itself is the record: views read the latest call's input from
 * the thread, so nothing is stored beside it and each call replaces the last.
 */
export const openItemsTool = defineAppTool({
  descriptor: {
    name: OPEN_ITEMS_TOOL,
    class: "self",
    description:
      "Show the person a connected source's open items (what waits on them, approvals, failed " +
      `or running work), up to ${OPEN_ITEMS_MAX}, each with the source's link. Each call ` +
      "replaces the last. Only when asked to keep such a list.",
  },
  audience: ["plain"],
  input: OpenItemsInput,
  handle: (_threadId, input) =>
    Effect.succeed({
      shown: input.items.length,
      ...(input.more === undefined ? {} : { more: input.more }),
    }),
});
