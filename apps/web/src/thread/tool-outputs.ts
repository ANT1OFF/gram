import {
  applyToolOutput,
  isOutputDeferred,
  MessageId,
  type GramUIMessage,
  type ThreadId,
  type ToolCallRef,
} from "@gram/contracts";
import * as Predicate from "effect/Predicate";
import { useMemo } from "react";
import { createStore, useStore } from "zustand";

import type { Api } from "@/api/types";

import { isToolPart, type AnyToolPart } from "./parts";

/** Where a tool call's part sits, which is how the server finds its output. */
export interface OutputSource {
  readonly threadId: ThreadId;
  readonly messageId: string;
}

export type OutputRead =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | {
      readonly status: "read";
      readonly output?: unknown;
      readonly errorText?: string | undefined;
    };

/** How many outputs stay once nothing shows them, so a row opened again has its at once. */
export const UNUSED_KEPT = 50;
const BATCH = 20;

const outputs = createStore<ReadonlyMap<string, OutputRead>>()(() => new Map());
const users = new Map<string, number>();

const isRunning = (part: AnyToolPart) =>
  part.state === "output-available" && part.preliminary === true;

const keyOf = ({ threadId, messageId }: OutputSource, toolCallId: string, running: boolean) =>
  JSON.stringify([threadId, messageId, toolCallId, running]);

const put = (entries: Iterable<readonly [string, OutputRead]>) => {
  const next = new Map(outputs.getState());
  for (const [key, read] of entries) if (users.has(key)) next.set(key, read);
  outputs.setState(next, true);
};

const hold = (keys: readonly string[]): (() => void) => {
  for (const key of keys) users.set(key, (users.get(key) ?? 0) + 1);
  const unused = [...users].filter(([, count]) => count === 0).map(([key]) => key);
  const dropped = unused.slice(0, Math.max(0, unused.length - UNUSED_KEPT));
  if (dropped.length > 0) {
    const next = new Map(outputs.getState());
    for (const key of dropped) {
      users.delete(key);
      next.delete(key);
    }
    outputs.setState(next, true);
  }
  return () => {
    for (const key of keys) {
      const left = users.get(key);
      if (left === undefined) continue;
      users.delete(key);
      users.set(key, left - 1);
    }
  };
};

export interface DeferredCall {
  readonly source: OutputSource;
  readonly toolCallId: string;
  readonly running: boolean;
}

const refOf = ({ source, toolCallId }: DeferredCall): ToolCallRef => ({
  messageId: MessageId.make(source.messageId),
  toolCallId,
});
const callKey = (call: DeferredCall) => keyOf(call.source, call.toolCallId, call.running);

/**
 * Reads what `calls` of one thread returned and holds it until the release: what was read before
 * isn't asked for again, but for a failed read and a running call's output so far.
 */
export function readOutputs(
  api: Pick<Api, "toolOutputs">,
  threadId: ThreadId,
  calls: readonly DeferredCall[],
): () => void {
  const release = hold(calls.map(callKey));
  const known = outputs.getState();
  const missing = calls.filter((call) => {
    const status = known.get(callKey(call))?.status;
    return call.running || status === undefined || status === "failed";
  });
  if (missing.length === 0) return release;
  put(
    missing
      .filter((call) => known.get(callKey(call))?.status !== "read")
      .map((call) => [callKey(call), { status: "loading" }]),
  );
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    api.toolOutputs(threadId, batch.map(refOf)).then(
      (answers) =>
        put(
          batch.map((call) => {
            const answer = answers.find(
              (each) =>
                each.toolCallId === call.toolCallId && each.messageId === call.source.messageId,
            );
            return [
              callKey(call),
              answer?.output === undefined && answer?.errorText === undefined
                ? { status: "failed" }
                : { status: "read", output: answer.output, errorText: answer.errorText },
            ];
          }),
        ),
      () => put(batch.map((call) => [callKey(call), { status: "failed" }])),
    );
  }
  return release;
}

/** Follows a running call's output until the release, which is when the server stops sending it. */
export function watchOutput(api: Pick<Api, "watchToolOutput">, call: DeferredCall): () => void {
  const key = callKey(call);
  const release = hold([key]);
  const abort = new AbortController();
  void (async () => {
    let output: unknown;
    try {
      for await (const event of api.watchToolOutput(
        call.source.threadId,
        refOf(call),
        abort.signal,
      )) {
        if (abort.signal.aborted) return;
        output = applyToolOutput(output, event);
        put([[key, { status: "read", output }]]);
      }
      if (output === undefined && !abort.signal.aborted) put([[key, { status: "failed" }]]);
    } catch {
      if (!abort.signal.aborted) put([[key, { status: "failed" }]]);
    }
  })();
  return () => {
    abort.abort();
    release();
  };
}

/** The call `part` is, when the feed left its output out. */
export const deferredCallOf = (
  source: OutputSource | undefined,
  part: AnyToolPart | undefined,
): DeferredCall | undefined =>
  source === undefined || part === undefined || !isOutputDeferred(part)
    ? undefined
    : { source, toolCallId: part.toolCallId, running: isRunning(part) };

const filled = <P extends AnyToolPart>(part: P, read: OutputRead | undefined): P => {
  if (read?.status !== "read") return part;
  const { outputDeferred: _, ...rest } = part as P & { outputDeferred?: true };
  if (part.state === "output-error") {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same part with its own error back
    return { ...rest, errorText: read.errorText ?? part.errorText } as unknown as P;
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the same part with its own output back
  return { ...rest, output: read.output ?? part.output } as unknown as P;
};

const printedSoFar = (part: AnyToolPart, read: OutputRead | undefined): OutputRead | undefined =>
  read?.status === "read" && Predicate.isObject(part.output) && Predicate.isObject(read.output)
    ? {
        status: "read",
        output: { ...part.output, stdout: read.output["stdout"], stderr: read.output["stderr"] },
      }
    : undefined;

/**
 * `part` with its output once that has been read (`DeferredOutput` reads it). With `partial`, a
 * command that just ended keeps what it had printed until what it returned is in, so its text
 * doesn't blink.
 */
export function useFilledPart<P extends AnyToolPart | undefined>(
  source: OutputSource | undefined,
  part: P,
  partial = true,
): P {
  const call = deferredCallOf(source, part);
  const read = useStore(outputs, (s) => (call === undefined ? undefined : s.get(callKey(call))));
  const printed = useStore(outputs, (s) =>
    call === undefined || call.running || !partial
      ? undefined
      : s.get(callKey({ ...call, running: true })),
  );
  return useMemo(
    () =>
      part === undefined || !isOutputDeferred(part)
        ? part
        : filled(part, read?.status === "read" ? read : printedSoFar(part, printed)),
    [part, read, printed],
  );
}

/** Names `calls`, the same for the same calls: what to read again on, as a feed's messages change. */
export const callsKey = (calls: readonly DeferredCall[]): string => calls.map(callKey).join(" ");

/** What reading `call` has come to. */
export const useOutputRead = (call: DeferredCall): OutputRead | undefined =>
  useStore(outputs, (s) => s.get(callKey(call)));

const callsCache = new WeakMap<GramUIMessage, readonly DeferredCall[]>();

/** The calls of `message` whose output the feed left out. */
export const deferredCallsOf = (
  threadId: ThreadId,
  message: GramUIMessage,
): readonly DeferredCall[] => {
  const cached = callsCache.get(message);
  if (cached !== undefined) return cached;
  const source = { threadId, messageId: message.id };
  const calls = message.parts.flatMap((part) => {
    const call = isToolPart(part) ? deferredCallOf(source, part) : undefined;
    return call === undefined ? [] : [call];
  });
  callsCache.set(message, calls);
  return calls;
};

const filledCache = new WeakMap<
  GramUIMessage,
  { reads: readonly (OutputRead | undefined)[]; message: GramUIMessage }
>();

const filledMessage = (
  threadId: ThreadId,
  message: GramUIMessage,
  known: ReadonlyMap<string, OutputRead>,
): GramUIMessage => {
  const calls = deferredCallsOf(threadId, message);
  if (calls.length === 0) return message;
  const reads = calls.map((call) => known.get(callKey(call)));
  const cached = filledCache.get(message);
  if (cached !== undefined && cached.reads.every((read, i) => read === reads[i]))
    return cached.message;
  const byCall = new Map(calls.map((call, i) => [call.toolCallId, reads[i]]));
  const whole = {
    ...message,
    parts: message.parts.map((part) =>
      isToolPart(part) && byCall.has(part.toolCallId)
        ? filled(part, byCall.get(part.toolCallId))
        : part,
    ),
  } as GramUIMessage;
  filledCache.set(message, { reads, message: whole });
  return whole;
};

/** `messages` with the output read for them, and whether any is still on its way or failed. */
export function useFilledMessages(
  threadId: ThreadId,
  messages: readonly GramUIMessage[],
): { messages: readonly GramUIMessage[]; loading: boolean; failed: boolean } {
  const known = useStore(outputs);
  return useMemo(() => {
    let loading = false;
    let failed = false;
    for (const message of messages) {
      for (const call of deferredCallsOf(threadId, message)) {
        const status = known.get(callKey(call))?.status;
        if (status === "failed") failed = true;
        else if (status !== "read") loading = true;
      }
    }
    return {
      messages: messages.map((message) => filledMessage(threadId, message, known)),
      loading,
      failed,
    };
  }, [threadId, messages, known]);
}

/** Forgets everything read, for tests. */
export const forgetOutputs = (): void => {
  users.clear();
  outputs.setState(new Map(), true);
};
