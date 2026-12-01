import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { openItemsTool } from "./open-items-tool.ts";
import { bindAppTools } from "./registry.ts";

const [tool] = bindAppTools([openItemsTool], "t-items" as ThreadId);

describe("set_open_items", () => {
  it.effect("takes a source's items and says how many it shows", () =>
    Effect.gen(function* () {
      const result = yield* tool!.run({
        source: "Source",
        items: [
          { kind: "approval", title: "Raise a requisition", link: "https://example.invalid/i" },
        ],
        more: 2,
      });
      expect(result).toEqual({ shown: 1, more: 2 });
    }),
  );

  it.effect("refuses an item whose link isn't a web address, or too many items", () =>
    Effect.gen(function* () {
      const badLink = yield* Effect.flip(
        tool!.run({
          source: "Source",
          items: [{ kind: "failed", title: "x", link: "file:///etc/passwd" }],
        }),
      );
      expect(badLink._tag).toBe("AppToolError");
      const tooMany = yield* Effect.flip(
        tool!.run({
          source: "Source",
          items: Array.from({ length: 31 }, (_, i) => ({ kind: "info", title: `i${i}` })),
        }),
      );
      expect(tooMany._tag).toBe("AppToolError");
    }),
  );
});
