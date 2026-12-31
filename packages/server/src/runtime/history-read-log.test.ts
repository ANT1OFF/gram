import { expect, it } from "@effect/vitest";
import { DAY_MS } from "../zone-time.ts";
import { readsByAge } from "./history-read-log.ts";

it("sums what was read by its age, and says nothing of what it held", () => {
  const now = 100 * DAY_MS;
  const read = (days: number, output?: string) => ({
    id: "secret",
    role: "assistant" as const,
    metadata: { createdAt: now - days * DAY_MS },
    parts: [
      { type: "text" as const, text: "secret" },
      ...(output === undefined
        ? []
        : [
            {
              type: "dynamic-tool" as const,
              toolName: "Bash",
              toolCallId: "c",
              state: "output-available" as const,
              input: {},
              output,
            },
          ]),
    ],
  });
  expect(readsByAge([read(1), read(6, "four"), read(7, "é"), read(31, "")], now)).toEqual({
    "2d": { messages: 1, outputs: 0, outputBytes: 0 },
    "7d": { messages: 2, outputs: 2, outputBytes: 10 },
    older: { messages: 1, outputs: 1, outputBytes: 2 },
  });
});
