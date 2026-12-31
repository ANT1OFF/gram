import type { GramUIMessage } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { DAY_MS } from "../zone-time.ts";

const ageOf = (at: number | undefined, now: number): string => {
  if (at === undefined) return "unknown";
  const days = (now - at) / DAY_MS;
  const within = [2, 7, 14, 30].find((most) => days <= most);
  return within === undefined ? "older" : `${within}d`;
};

/**
 * What was read of each age: messages, tool outputs and their size. No text and no ids. `2d` holds
 * what is two days old or less, `7d` up to seven, and so on.
 */
export const readsByAge = (messages: ReadonlyArray<GramUIMessage>, now: number) => {
  const ages: Record<string, { messages: number; outputs: number; outputBytes: number }> = {};
  for (const { metadata, parts } of messages) {
    const age = (ages[ageOf(metadata?.createdAt, now)] ??= {
      messages: 0,
      outputs: 0,
      outputBytes: 0,
    });
    age.messages += 1;
    for (const part of parts) {
      const output =
        "output" in part ? part.output : "errorText" in part ? part.errorText : undefined;
      if (output === undefined) continue;
      age.outputs += 1;
      age.outputBytes += Buffer.byteLength(JSON.stringify(output) ?? "");
    }
  }
  return ages;
};

/** With `GRAM_HISTORY_READ_LOG=1`, logs how old the history a window asked for is. */
export const logHistoryRead = (
  what: "messages" | "toolOutputs",
  messages: ReadonlyArray<GramUIMessage>,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (process.env["GRAM_HISTORY_READ_LOG"] !== "1" || messages.length === 0) return Effect.void;
    const ages: Record<string, string> = Object.fromEntries(
      Object.entries(readsByAge(messages, Date.now())).map(([age, read]) => [
        `age_${age}`,
        `${read.messages} messages, ${read.outputs} outputs, ${read.outputBytes} bytes`,
      ]),
    );
    return Effect.logInfo("history read").pipe(Effect.annotateLogs({ what, ...ages }));
  });
