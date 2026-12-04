import type { ThreadId } from "@gram/contracts";
import type { DragEvent } from "react";
import { describe, expect, it } from "vitest";

import {
  draggedPathOf,
  mentionOfPath,
  pathDragProps,
  PATH_DRAG_TYPE,
  placeMention,
  takesDrag,
} from "./path-drag";

const T = "t-1" as ThreadId;
const ROOT = "/work/api";

/** A DataTransfer as far as a drag's start and drop use it. */
const transfer = (entries: Record<string, string> = {}, files = false) => {
  const data = new Map(Object.entries(entries));
  return {
    effectAllowed: "all",
    get types() {
      return [...data.keys(), ...(files ? ["Files"] : [])];
    },
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
  } as unknown as DataTransfer;
};

describe("a dragged path", () => {
  it("round-trips from a row's drag to the composer's drop, with its path as text for elsewhere", () => {
    const data = transfer();
    let stopped = false;
    pathDragProps({ threadId: T, path: `${ROOT}/src/a.ts`, kind: "file" }).onDragStart({
      dataTransfer: data,
      stopPropagation: () => {
        stopped = true;
      },
    } as unknown as DragEvent<HTMLElement>);
    expect(stopped).toBe(true);
    expect(takesDrag(data)).toBe(true);
    expect(data.getData("text/plain")).toBe(`${ROOT}/src/a.ts`);
    expect(draggedPathOf(data)).toEqual({ threadId: T, path: `${ROOT}/src/a.ts`, kind: "file" });
  });

  it("isn't read from a drop that isn't one of Gram's rows, or whose data doesn't parse", () => {
    expect(draggedPathOf(transfer({ "text/plain": "/etc/passwd" }))).toBeUndefined();
    expect(draggedPathOf(transfer({ [PATH_DRAG_TYPE]: "{" }))).toBeUndefined();
    expect(
      draggedPathOf(transfer({ [PATH_DRAG_TYPE]: JSON.stringify({ threadId: T, path: "" }) })),
    ).toBeUndefined();
    expect(takesDrag(transfer({ "text/plain": "words" }))).toBe(false);
    expect(takesDrag(transfer({}, true))).toBe(true);
  });
});

describe("mentionOfPath", () => {
  it("writes a path in the checkout as `@` would, relative, a folder with its slash", () => {
    expect(mentionOfPath(`${ROOT}/src/a.ts`, "file", ROOT)).toBe("@src/a.ts");
    expect(mentionOfPath(`${ROOT}/src`, "dir", `${ROOT}/`)).toBe("@src/");
    expect(mentionOfPath(`${ROOT}/my notes.md`, "file", ROOT)).toBe('@"my notes.md"');
  });

  it("keeps a path outside the checkout absolute, a sibling folder with a shared prefix included", () => {
    expect(mentionOfPath("/work/web/src/b.ts", "file", ROOT)).toBe("@/work/web/src/b.ts");
    expect(mentionOfPath("/work/api-old/c.ts", "file", ROOT)).toBe("@/work/api-old/c.ts");
    expect(mentionOfPath("/work/api/c.ts", "file", undefined)).toBe("@/work/api/c.ts");
  });
});

describe("placeMention", () => {
  it("spaces the mention from the words around it and puts the caret after it", () => {
    expect(placeMention("look at", 7, 7, "@a.ts")).toEqual({
      insert: " @a.ts ",
      text: "look at @a.ts ",
      caret: 14,
    });
    expect(placeMention("look  please", 5, 5, "@a.ts").text).toBe("look @a.ts please");
    expect(placeMention("", 0, 0, "@a.ts").text).toBe("@a.ts ");
    expect(placeMention("see THIS now", 4, 8, "@a.ts").text).toBe("see @a.ts now");
  });
});
