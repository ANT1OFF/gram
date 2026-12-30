import {
  type Attachment,
  fieldsOf,
  type GramUIMessage,
  type MessageId,
  type ThreadId,
  type UserInput,
} from "@gram/contracts";
import { create } from "zustand";
import { persist, type PersistStorage } from "zustand/middleware";

import { pagePerson } from "@/api/page-person";
import { serverBase } from "@/api/server-base";

import { OUTGOING_KEY } from "./outgoing-key";

/**
 * Where a message on its way to the server stands. `sending` until the server answers, waiting for
 * the connection included; `checking` when the answer was lost and the server is asked about it;
 * `taken` once the server has it and this window's feed hasn't shown it yet; `failed` when it
 * certainly isn't there; `unknown` when nobody can say; `returned` once its words went back in the
 * box while it may still arrive.
 */
export type OutgoingState = "sending" | "checking" | "taken" | "failed" | "unknown" | "returned";

/** A message this window sent, kept until the server's own copy stands in its place. */
export interface Outgoing {
  /** The `clientMessageId` it is sent under, which the server's copy carries. */
  readonly id: string;
  /** The server it is for: one page's origin can serve several (`serverBase`). */
  readonly base: string;
  /** Who wrote it, where the page knows who is signed in: it is theirs alone (`pagePerson`). */
  readonly person?: string | undefined;
  readonly threadId: ThreadId;
  readonly input: UserInput;
  /** What was typed, without the notes and comments `input` carries with it. */
  readonly typed: string;
  readonly how: "send" | "steer" | "interrupt";
  /** Where it will stand: in the conversation, or in the list of queued messages. */
  readonly place: "conversation" | "queue";
  /** Epoch ms it was sent. */
  readonly at: number;
  readonly state: OutgoingState;
  /** Why it failed, or what isn't known, for the person. */
  readonly why?: string | undefined;
  /** A call went out for it, so the server may have it. */
  readonly attempted?: boolean | undefined;
  /** The server has answered for this id, so sending it again takes a new one. */
  readonly spent?: boolean | undefined;
  /** What stayed behind for the same reason, so it is sent again together, in order. */
  readonly batch?: string | undefined;
  /** Its copy can't be known by an id: an embedding app that couldn't say which carries it. */
  readonly keyless?: boolean | undefined;
  /** The id its copy has where the embedding app carries it under another. */
  readonly arrivesAs?: string | undefined;
  /** The message it replaces, rewound to before it goes. */
  readonly edit?: { readonly messageId: MessageId; readonly files: boolean } | undefined;
}

interface OutgoingStore {
  readonly all: readonly Outgoing[];
  add(entry: Outgoing): void;
  patch(id: string, change: Partial<Outgoing>): void;
  drop(id: string): void;
}

const isOutgoing = (value: unknown): value is Outgoing => {
  const fields = fieldsOf(value);
  return (
    ["id", "base", "threadId", "typed", "how", "place", "state"].every(
      (key) => typeof fields.get(key) === "string",
    ) &&
    typeof fields.get("at") === "number" &&
    typeof fieldsOf(fields.get("input")).get("text") === "string"
  );
};

const asAReloadFindsThem = (persisted: unknown): readonly Outgoing[] => {
  const all = fieldsOf(persisted).get("all");
  return (Array.isArray(all) ? all : [])
    .filter(isOutgoing)
    .map((entry) =>
      entry.state === "sending" || entry.state === "taken"
        ? { ...entry, state: "checking" as const }
        : entry,
    );
};

const storageThatNeverStopsASend: PersistStorage<Pick<OutgoingStore, "all">> = {
  getItem: (name) => {
    try {
      const all = asAReloadFindsThem(
        fieldsOf(JSON.parse(sessionStorage.getItem(name) ?? "null")).get("state"),
      );
      return { state: { all }, version: 1 };
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      if (value.state.all.length === 0) sessionStorage.removeItem(name);
      else sessionStorage.setItem(name, JSON.stringify(value));
    } catch (error) {
      console.warn("a message being sent isn't kept for a reload", error);
    }
  },
  removeItem: (name) => sessionStorage.removeItem(name),
};

/** Messages this window is sending, in the order they were sent, which outlive its reload in session storage, as drafts do. */
export const useOutgoingStore = create<OutgoingStore>()(
  persist(
    (set) => ({
      all: [],
      add: (entry) => set((s) => ({ all: [...s.all.filter((e) => e.id !== entry.id), entry] })),
      patch: (id, change) =>
        set((s) =>
          s.all.some((e) => e.id === id)
            ? { all: s.all.map((e) => (e.id === id ? { ...e, ...change } : e)) }
            : s,
        ),
      drop: (id) =>
        set((s) =>
          s.all.some((e) => e.id === id) ? { all: s.all.filter((e) => e.id !== id) } : s,
        ),
    }),
    {
      name: OUTGOING_KEY,
      version: 1,
      storage: storageThatNeverStopsASend,
      partialize: ({ all }) => ({ all }),
    },
  ),
);

export const outgoing = (id: string): Outgoing | undefined =>
  useOutgoingStore.getState().all.find((entry) => entry.id === id);

/** Whether it was written on the server this page talks to, by who is signed in to it now. */
export const isOwn = ({ base, person }: Outgoing): boolean =>
  base === serverBase() && person === pagePerson();

/** The messages of who is signed in on their way to `threadId` on this page's server. */
export const outgoingTo = (all: readonly Outgoing[], threadId: ThreadId): readonly Outgoing[] =>
  all.filter((entry) => entry.threadId === threadId && isOwn(entry));

const PREFIX = "outgoing:";

/** The id of the message a row draws for one on its way, or `undefined` for the server's own. */
export const outgoingIdOf = (message: Pick<GramUIMessage, "id">): string | undefined =>
  message.id.startsWith(PREFIX) ? message.id.slice(PREFIX.length) : undefined;

const fileUrl = ({ path }: Attachment) => {
  const parts = path.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");
  return parts.startsWith("/") ? `file://${parts}` : `file:///${parts}`;
};

/** `entry` as the message the server will make of it, so it is drawn as it will stand. */
export const outgoingMessage = ({ id, arrivesAs, at, input }: Outgoing): GramUIMessage => ({
  id: `${PREFIX}${id}`,
  role: "user",
  metadata: { createdAt: at, author: "user", clientMessageId: arrivesAs ?? id },
  parts: [
    { type: "text", text: input.text },
    ...(input.attachments ?? []).map((attachment) => ({
      type: "file" as const,
      mediaType: attachment.mediaType ?? "application/octet-stream",
      filename: attachment.name ?? attachment.path.split(/[\\/]/).at(-1) ?? attachment.path,
      url: fileUrl(attachment),
    })),
  ],
});

/** What a row of the conversation or the queue is known by: the same before and after it arrives. */
export const rowKey = (message: GramUIMessage): string =>
  message.metadata?.clientMessageId ?? message.id;
