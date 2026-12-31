import type { GramUIMessage, GramUIMessageChunk } from "@gram/contracts";
import * as Predicate from "effect/Predicate";
import type { MessageDelta } from "../persistence/message-progress.ts";

type Part = Record<string, unknown> & { type: string };
type LooseChunk = Record<string, unknown> & { type: string };

const approvalOf = (part: Part) => {
  const approval = part["approval"];
  return Predicate.isObject(approval) ? approval : undefined;
};
const isList = (value: unknown): value is ReadonlyArray<unknown> => Array.isArray(value);
const streaming = (parts: Map<string, Part>) =>
  [...parts.values()].some((part) => part["state"] === "streaming");

export class MessageAccumulator {
  private readonly parts: Array<Part> = [];
  private metadata: Record<string, unknown> | undefined;
  private readonly textParts = new Map<string, Part>();
  private readonly reasoningParts = new Map<string, Part>();
  private readonly toolParts = new Map<string, Part>();
  /** The parts and metadata changed since `saved`. */
  private readonly touched = new Set<Part>();
  private savedMetadata: Record<string, unknown> | undefined;
  /** Something stored was taken out, which a delta can't say. */
  private cut = false;

  readonly messageId: string;

  constructor(messageId: string) {
    this.messageId = messageId;
  }

  /** Applies one chunk; true when it completed a part (or the message) and a snapshot is due. */
  apply(chunk: GramUIMessageChunk): boolean {
    const c: LooseChunk = chunk;
    switch (c.type) {
      case "start":
      case "message-metadata":
        this.mergeMetadata(c["messageMetadata"]);
        return false;
      case "finish":
        this.mergeMetadata(c["messageMetadata"]);
        return true;
      case "abort":
        return true;
      case "start-step":
        this.add({ type: "step-start" });
        return false;
      case "finish-step":
      case "error":
        return false;
      case "reset-step": {
        const lastStep = this.parts.findLastIndex((p) => p.type === "step-start");
        const gone = new Set(this.parts.splice(lastStep + 1));
        if (gone.size === 0) return false;
        this.cut = true;
        for (const known of [this.textParts, this.reasoningParts, this.toolParts])
          for (const [id, part] of known) if (gone.has(part)) known.delete(id);
        return false;
      }

      case "text-start":
      case "reasoning-start": {
        const part: Part = {
          type: c.type === "text-start" ? "text" : "reasoning",
          text: "",
          state: "streaming",
          ...pick(c, "providerMetadata"),
        };
        this.add(part);
        (c.type === "text-start" ? this.textParts : this.reasoningParts).set(String(c["id"]), part);
        return false;
      }
      case "text-delta":
      case "reasoning-delta": {
        const part = (c.type === "text-delta" ? this.textParts : this.reasoningParts).get(
          String(c["id"]),
        );
        if (part !== undefined) {
          part["text"] = `${String(part["text"])}${String(c["delta"])}`;
          this.touched.add(part);
        }
        return false;
      }
      case "text-end":
      case "reasoning-end": {
        const part = (c.type === "text-end" ? this.textParts : this.reasoningParts).get(
          String(c["id"]),
        );
        if (part === undefined) return false;
        part["state"] = "done";
        Object.assign(part, pick(c, "providerMetadata"));
        this.touched.add(part);
        return true;
      }

      case "tool-input-start":
        this.tool(c, { state: "input-streaming", input: undefined });
        return false;
      case "tool-input-delta":
        return false;
      case "tool-input-available":
        this.tool(c, { state: "input-available", input: c["input"] });
        return false;
      case "tool-input-error":
        this.tool(c, { state: "output-error", input: c["input"], errorText: c["errorText"] });
        return true;
      case "tool-approval-request":
        this.tool(c, {
          state: "approval-requested",
          approval: {
            id: c["approvalId"],
            ...pick(c, "isAutomatic", "signature"),
            ...(c["approvalDescriptor"] === undefined
              ? {}
              : { descriptor: c["approvalDescriptor"] }),
            ...(c["reason"] === undefined ? {} : { requestReason: c["reason"] }),
          },
        });
        return false;
      case "tool-approval-response": {
        const part = [...this.toolParts.values()].find(
          (p) => approvalOf(p)?.["id"] === c["approvalId"],
        );
        if (part === undefined) return false;
        part["state"] = "approval-responded";
        part["approval"] = {
          ...approvalOf(part),
          approved: c["approved"],
          ...pick(c, "reason"),
        };
        this.touched.add(part);
        return false;
      }
      case "tool-output-available":
        this.tool(c, {
          state: "output-available",
          output: c["output"],
          preliminary: c["preliminary"],
        });
        return c["preliminary"] !== true;
      case "tool-output-error":
        this.tool(c, { state: "output-error", errorText: c["errorText"] });
        return true;
      case "tool-output-denied":
        this.tool(c, { state: "output-denied" });
        return true;

      case "source-url":
      case "source-document":
      case "file":
      case "reasoning-file":
      case "custom":
        this.add({ ...c });
        return true;
    }

    if (c.type.startsWith("data-")) {
      if (c["transient"] === true) return false;
      const existing =
        c["id"] === undefined
          ? undefined
          : this.parts.find((p) => p.type === c.type && p["id"] === c["id"]);
      if (existing === undefined) {
        this.add({ type: c.type, ...pick(c, "id"), data: c["data"] });
      } else {
        existing["data"] = c["data"];
        this.touched.add(existing);
      }
      return true;
    }
    return false;
  }

  /** Becomes `message`, which a Gram stored: its tool calls can still end, its text is over. */
  adopt(message: GramUIMessage): void {
    const { parts, metadata } = structuredClone(message);
    this.parts.length = 0;
    for (const known of [this.textParts, this.reasoningParts, this.toolParts]) known.clear();
    this.metadata = { ...this.metadata, ...metadata };
    this.cut = true;
    for (const part of parts) {
      const loose: Part = { ...part };
      this.add(loose);
      if (typeof loose["toolCallId"] === "string" && part.type !== "data-tool-image")
        this.toolParts.set(loose["toolCallId"], loose);
    }
  }

  /** The message's parts as they stand, read-only: `snapshot` without the copy. */
  get said(): GramUIMessage["parts"] {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as in `snapshot`
    return this.parts as unknown as GramUIMessage["parts"];
  }

  /** The message's metadata as it stands, read-only. */
  get about(): Readonly<Record<string, unknown>> | undefined {
    return this.metadata;
  }

  snapshot(): GramUIMessage {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- each part is built from its GramUIMessageChunk by the AI SDK's own rules; the loose Part records can't name the part union
    return structuredClone({
      id: this.messageId,
      role: "assistant",
      parts: this.parts,
      ...(this.metadata === undefined ? {} : { metadata: this.metadata }),
    }) as unknown as GramUIMessage;
  }

  /** What changed since `saved`; `undefined` when only the whole message can say it. */
  delta(): MessageDelta | undefined {
    const { toolTimes: savedTimes, ...before } = this.savedMetadata ?? {};
    const { toolTimes, ...now } = this.metadata ?? {};
    const metadata = changedOrGone(before, now);
    const times = changedOrGone(savedTimes, toolTimes);
    if (this.cut || metadata === undefined || times === undefined) return undefined;
    return {
      parts: [...this.touched].map((part) => ({ at: this.parts.lastIndexOf(part), part })),
      metadata,
      toolTimes: times,
    };
  }

  /** What the message holds now is stored: `delta` counts from here. */
  saved(): void {
    this.touched.clear();
    this.cut = false;
    this.savedMetadata = this.metadata;
  }

  /** The tool part for `toolCallId` as it stands, read-only; `undefined` before its first chunk. */
  toolPart(toolCallId: string): Readonly<Part> | undefined {
    return this.toolParts.get(toolCallId);
  }

  /** Whether a later event updates a part this reply opened before a split. */
  updates(chunk: GramUIMessageChunk | { readonly toolCallId: string }): boolean {
    if ("toolCallId" in chunk) return this.toolParts.has(chunk.toolCallId);
    if (chunk.type === "tool-approval-response")
      return [...this.toolParts.values()].some((p) => approvalOf(p)?.["id"] === chunk.approvalId);
    if (chunk.type === "text-delta" || chunk.type === "text-end")
      return this.textParts.get(chunk.id)?.["state"] === "streaming";
    if (chunk.type === "reasoning-delta" || chunk.type === "reasoning-end")
      return this.reasoningParts.get(chunk.id)?.["state"] === "streaming";
    return false;
  }

  /** A provider's output snapshot does not finish the underlying command. */
  preliminaryTools(): readonly string[] {
    return [...this.toolParts.entries()].flatMap(([id, part]) =>
      part["state"] === "output-available" && part["preliminary"] === true ? [id] : [],
    );
  }

  /** Tool calls the agent took up and gave no result for: still reading as running. */
  unfinishedTools(): readonly string[] {
    return [...this.toolParts.entries()].flatMap(([id, part]) =>
      part["state"] === "input-streaming" || part["state"] === "input-available" ? [id] : [],
    );
  }

  /** No tool call, text or reasoning still under way: a later part can start a new message. */
  settled(): boolean {
    return (
      this.unfinishedTools().length === 0 &&
      this.preliminaryTools().length === 0 &&
      !streaming(this.textParts) &&
      !streaming(this.reasoningParts)
    );
  }

  private add(part: Part) {
    this.parts.push(part);
    this.touched.add(part);
  }

  private mergeMetadata(metadata: unknown) {
    if (!Predicate.isObject(metadata)) return;
    const previousIds = this.metadata?.["agentMessageIds"],
      incomingIds = metadata["agentMessageIds"];
    this.metadata = { ...this.metadata, ...metadata };
    if (isList(previousIds) && isList(incomingIds)) {
      this.metadata["agentMessageIds"] = [...new Set([...previousIds, ...incomingIds])];
    }
  }

  private tool(c: LooseChunk, patch: Record<string, unknown>) {
    const toolCallId = String(c["toolCallId"]);
    let part = this.toolParts.get(toolCallId);
    if (part === undefined) {
      const dynamic = c["dynamic"] === true;
      part = {
        type: dynamic ? "dynamic-tool" : `tool-${String(c["toolName"])}`,
        ...(dynamic ? { toolName: c["toolName"] } : {}),
        toolCallId,
      };
      this.add(part);
      this.toolParts.set(toolCallId, part);
    }
    Object.assign(part, pick(c, "providerExecuted", "title", "toolMetadata"), patch);
    if (part.type === "dynamic-tool" && c["toolName"] !== undefined) {
      part["toolName"] = c["toolName"];
    }
    if (patch["state"] === "input-available" || patch["state"] === "output-error") {
      Object.assign(part, pick(c, "providerMetadata"));
    }
    for (const key of Object.keys(patch)) if (patch[key] === undefined) delete part[key];
    this.touched.add(part);
  }
}

const entriesOf = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? { ...value } : {};

const changedOrGone = (before: unknown, now: unknown): Record<string, unknown> | undefined => {
  if (now === before) return {};
  const [old, held] = [entriesOf(before), entriesOf(now)];
  if (Object.keys(old).some((key) => old[key] !== undefined && held[key] === undefined))
    return undefined;
  return Object.fromEntries(Object.entries(held).filter(([key, value]) => old[key] !== value));
};

const pick = (c: LooseChunk, ...keys: ReadonlyArray<string>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (c[key] !== undefined) out[key] = c[key];
  return out;
};
