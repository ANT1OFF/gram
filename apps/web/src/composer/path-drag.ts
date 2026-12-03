import { effectiveCheckout, ThreadId } from "@gram/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { DragEvent } from "react";

import { focusPaneComposer } from "@/shell/pane-focus";
import { nextFrame } from "@/stores/frame-batch";
import { useDraftStore } from "@/stores/drafts";
import { useLayoutStore } from "@/stores/layout";
import { useThreadsStore } from "@/stores/threads";

import { formatMention } from "./mention";

/** A file or folder of a thread's checkout dragged from Files or a diff: a reference, not an upload. */
export interface DraggedPath {
  readonly threadId: ThreadId;
  /** Absolute, on the thread's machine. */
  readonly path: string;
  readonly kind: "file" | "dir";
}

/** The drag's own type, which only Gram's rows set; a drop from the desktop carries "Files". */
export const PATH_DRAG_TYPE = "application/x-gram-path";

/**
 * Makes a row draggable as `dragged`. Its path goes as text too, so a drop on an editor or a
 * terminal outside Gram gets the path. Nested rows stop the drag at the innermost one.
 */
export const pathDragProps = (dragged: DraggedPath) => ({
  draggable: true,
  onDragStart: (event: DragEvent<HTMLElement>) => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(PATH_DRAG_TYPE, JSON.stringify(dragged));
    event.dataTransfer.setData("text/plain", dragged.path);
  },
});

const decodeDragged = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      threadId: ThreadId,
      path: Schema.NonEmptyString,
      kind: Schema.Literals(["file", "dir"]),
    }),
  ),
);

/** The path a drop carries, `undefined` when it isn't one of Gram's rows or doesn't parse. */
export function draggedPathOf(data: DataTransfer): DraggedPath | undefined {
  const raw = data.getData(PATH_DRAG_TYPE);
  if (raw === "") return undefined;
  return Option.getOrUndefined(decodeDragged(raw));
}

/** Whether a drag over the composer is one it takes: desktop files or one of Gram's rows. */
export const takesDrag = (data: DataTransfer): boolean =>
  data.types.includes("Files") || data.types.includes(PATH_DRAG_TYPE);

/**
 * The mention for `path` as `@` would write it: relative to the thread's checkout `root` when it is
 * inside it, absolute otherwise (another repository's worktree of the same thread). A folder ends
 * in `/`.
 */
export function mentionOfPath(
  path: string,
  kind: "file" | "dir",
  root: string | undefined,
): string {
  const base = root?.replace(/\/+$/, "");
  const inside = base !== undefined && base !== "" && path.startsWith(`${base}/`);
  const relative = inside ? path.slice(base.length + 1) : path;
  return formatMention(kind === "dir" ? `${relative.replace(/\/+$/, "")}/` : relative);
}

/**
 * `text` with `mention` put over the selection from `start` to `end`, spaced from the words around
 * it, and where the caret goes: after the mention and its space.
 */
export function placeMention(
  text: string,
  start: number,
  end: number,
  mention: string,
): { readonly insert: string; readonly text: string; readonly caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const insert = `${before === "" || /\s$/.test(before) ? "" : " "}${mention}${/^\s/.test(after) ? "" : " "}`;
  return { insert, text: `${before}${insert}${after}`, caret: start + insert.length };
}

/**
 * Adds a mention of `path` to the end of `threadId`'s draft and focuses its composer there, for
 * the rows' "Mention in message", the keyboard's way to what a drag does.
 */
export function mentionInMessage(threadId: ThreadId, path: string, kind: "file" | "dir"): void {
  const thread = useThreadsStore.getState().byId[threadId]?.thread;
  const mention = mentionOfPath(path, kind, thread && effectiveCheckout(thread).path);
  const drafts = useDraftStore.getState();
  const current = drafts.text[threadId] ?? "";
  drafts.setText(threadId, placeMention(current, current.length, current.length, mention).text);
  focusPaneComposer(useLayoutStore.getState().grid.focused, { always: true });
  nextFrame(() => {
    const composer = document.activeElement;
    if (composer instanceof HTMLTextAreaElement) {
      composer.setSelectionRange(composer.value.length, composer.value.length);
    }
  });
}
