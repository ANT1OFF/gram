import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { ThreadFeedEvent } from "./events.ts";
import { MessageId } from "./ids.ts";
import { splitToolImageOutput } from "./tool-image-output.ts";
import type { GramUIMessage, GramUIMessageChunk } from "./ui-message.ts";

/**
 * Tool output a feed leaves out until someone opens its row. A client that passes `deferOutputs` to
 * `thread.subscribe` or `thread.history` gets the calls of `DEFERRED_TOOLS` with their long text
 * emptied and `outputDeferred` set, and reads the rest with `thread.toolOutputs`, or with
 * `thread.watchToolOutput` while the call runs. Other calls come whole: a client reads what is in
 * an edit's, a subagent's or a connector's output without opening its row.
 */
export const DEFERRED_TOOLS: ReadonlySet<string> = new Set([
  "Bash",
  "Read",
  "Grep",
  "Glob",
  "WebFetch",
]);

/** Text up to this long stays in the feed: asking for it apart would cost more than it saves. */
export const DEFERRED_TEXT_MIN = 2_000;

/** How many calls one `thread.toolOutputs` may name. */
export const TOOL_OUTPUTS_MAX = 100;

export const ToolCallRef = Schema.Struct({ messageId: MessageId, toolCallId: Schema.String });
export type ToolCallRef = typeof ToolCallRef.Type;

/** What a call returned, whole: its output, or its error's text. Neither when it isn't known. */
export const ToolOutput = Schema.Struct({
  ...ToolCallRef.fields,
  output: Schema.optionalKey(Schema.Unknown),
  errorText: Schema.optionalKey(Schema.String),
});
export type ToolOutput = typeof ToolOutput.Type;

/**
 * Pushed on `thread.watchToolOutput`: the output whole, then as `append` what its `stdout` gained.
 * `keep` is how many characters the text then has, counted from its end, since an agent keeps only
 * the tail of a long output. The stream ends when the call does.
 */
export const ToolOutputEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("whole"), output: Schema.Unknown }),
  Schema.Struct({
    type: Schema.Literal("append"),
    text: Schema.String,
    keep: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
]);
export type ToolOutputEvent = typeof ToolOutputEvent.Type;

type Fields = Readonly<Record<string, unknown>>;

const recordOf = (value: unknown): Fields => (Predicate.isObject(value) ? value : {});

const stdoutOf = (output: unknown): string | undefined =>
  Predicate.isObject(output) && typeof output["stdout"] === "string" ? output["stdout"] : undefined;

const longestOverlap = (before: string, after: string): number => {
  const borders = new Int32Array(after.length);
  let match = 0;
  for (let i = 1; i < after.length; i++) {
    while (match > 0 && after[i] !== after[match]) match = borders[match - 1]!;
    if (after[i] === after[match]) match++;
    borders[i] = match;
  }
  match = 0;
  for (let i = Math.max(0, before.length - after.length); i < before.length; i++) {
    while (match > 0 && (match === after.length || before[i] !== after[match]))
      match = borders[match - 1]!;
    if (before[i] === after[match]) match++;
  }
  return match;
};

const appended = (before: string, after: string): string =>
  after.slice(after.startsWith(before) ? before.length : longestOverlap(before, after));

/** What takes a watcher from `before` to `after`, both whole outputs. */
export const toolOutputEvent = (before: unknown, after: unknown): ToolOutputEvent => {
  const was = stdoutOf(before);
  const is = stdoutOf(after);
  if (was !== undefined && is !== undefined) {
    const rest = (output: unknown) => JSON.stringify({ ...recordOf(output), stdout: "" });
    if (rest(before) === rest(after))
      return { type: "append", text: appended(was, is), keep: is.length };
  }
  return { type: "whole", output: after };
};

/** `output` with `event` applied: the other half of `toolOutputEvent`. */
export const applyToolOutput = (output: unknown, event: ToolOutputEvent): unknown => {
  if (event.type === "whole") return event.output;
  const text = `${stdoutOf(output) ?? ""}${event.text}`;
  return {
    ...recordOf(output),
    stdout: event.keep === 0 ? "" : text.slice(-event.keep),
  };
};

const without = (value: unknown, max: number): unknown => {
  if (typeof value === "string") return value.length > max ? "" : value;
  if (Array.isArray(value)) return JSON.stringify(value).length > max ? [] : value;
  if (!Predicate.isObject(value)) return value;
  let changed = false;
  const kept = Object.entries(value).map(([key, field]) => {
    const each = without(field, max);
    if (each !== field) changed = true;
    return [key, each] as const;
  });
  return changed ? Object.fromEntries(kept) : value;
};

const ERROR_KEPT = 200;

const deferred = <R extends Fields>(result: R): R => {
  if (typeof result["errorText"] === "string") {
    return result["errorText"].length > DEFERRED_TEXT_MIN
      ? {
          ...result,
          errorText: result["errorText"].slice(0, ERROR_KEPT),
          outputDeferred: true,
        }
      : result;
  }
  const output = result["output"];
  if (output === undefined || splitToolImageOutput(output).images.length > 0) return result;
  if (result["preliminary"] === true)
    return { ...result, output: without(output, 0), outputDeferred: true };
  const kept = without(output, DEFERRED_TEXT_MIN);
  return kept === output ? result : { ...result, output: kept, outputDeferred: true };
};

const toolOf = (part: Fields): string | undefined => {
  const type = String(part["type"]);
  if (type === "dynamic-tool") return String(part["toolName"]);
  return type.startsWith("tool-") ? type.slice("tool-".length) : undefined;
};

const defers = (tool: string | undefined): boolean =>
  tool !== undefined && DEFERRED_TOOLS.has(tool);

/** Whether a part's output was left out of the feed, so what it holds is not what came back. */
export const isOutputDeferred = (part: unknown): boolean =>
  Predicate.isObject(part) && part["outputDeferred"] === true;

/** `message` with its deferred tools' long output left out; the same message when it has none. */
export const deferOutputs = (message: GramUIMessage): GramUIMessage => {
  let changed = false;
  const parts = message.parts.map((part) => {
    if (!defers(toolOf(part))) return part;
    const each = deferred(part);
    if (each !== part) changed = true;
    return each;
  });
  return changed ? { ...message, parts } : message;
};

/**
 * One subscription's feed with long output left out: maps each event in order, `undefined` for one
 * that says nothing new. A running command's output is said once, emptied, so the row reads as
 * running; what it prints after that goes only to who watches it.
 */
export const deferringFeed = (): ((event: ThreadFeedEvent) => ThreadFeedEvent | undefined) => {
  const running = new Map<string, { shown?: string }>();
  const remember = (message: GramUIMessage) => {
    for (const part of message.parts) {
      if (!defers(toolOf(part)) || !("toolCallId" in part)) continue;
      const over =
        part.state === "output-error" ||
        part.state === "output-denied" ||
        (part.state === "output-available" && part.preliminary !== true);
      if (!over) running.set(part.toolCallId, {});
    }
    return deferOutputs(message);
  };
  const chunkOf = (chunk: GramUIMessageChunk): GramUIMessageChunk | undefined => {
    switch (chunk.type) {
      case "tool-input-start":
      case "tool-input-available":
        if (defers(chunk.toolName) && !running.has(chunk.toolCallId))
          running.set(chunk.toolCallId, {});
        return chunk;
      case "tool-output-available":
      case "tool-output-error": {
        const call = running.get(chunk.toolCallId);
        if (call === undefined) return chunk;
        const each = deferred(chunk);
        if (chunk.type === "tool-output-error" || chunk.preliminary !== true) {
          running.delete(chunk.toolCallId);
          return each;
        }
        if (each === chunk) return chunk;
        const shown = JSON.stringify(each);
        if (shown === call.shown) return undefined;
        call.shown = shown;
        return each;
      }
      default:
        return chunk;
    }
  };
  return (event) => {
    switch (event.type) {
      case "messages":
      case "resumed":
        running.clear();
        return { ...event, messages: event.messages.map(remember) };
      case "message":
        return { ...event, message: remember(event.message) };
      case "chunk": {
        const chunk = chunkOf(event.chunk);
        return chunk === undefined
          ? undefined
          : chunk === event.chunk
            ? event
            : { ...event, chunk };
      }
      case "caughtUp":
        return event;
    }
  };
};
