import { describe, expect, it } from "vitest";
import {
  parseStandIn,
  type SharedStandIn,
  STAND_IN_MAX_BYTES,
  standInName,
  standInText,
} from "./stand-in.ts";

const HASH = "a".repeat(64);
const FRAME: SharedStandIn = {
  path: "frames/0412.png",
  sha256: HASH,
  size: 4_404_019,
  mtimeMs: Date.UTC(2026, 11, 1, 14, 2, 30, 125),
  version: 812,
  writer: "UI pass",
};

const read = (standIn: SharedStandIn, name = standInName(standIn.path)) =>
  parseStandIn(name, standInText(standIn));

describe("a stand-in", () => {
  it("reads back as the version it was written for", () => {
    expect(read(FRAME)).toEqual(FRAME);
    const bare = { path: "a.txt", sha256: HASH, size: 0, mtimeMs: 0 };
    expect(read(bare)).toEqual(bare);
  });

  it("reads back a writer whose title has quotes, line breaks or is long, as written", () => {
    const standIn = read({ ...FRAME, writer: `say "hi"\nthen\tgo ${"x".repeat(200)}` });
    expect(standIn?.sha256).toBe(HASH);
    expect(standIn?.writer).not.toMatch(/["\n\t]/);
    expect(read(standIn!)).toEqual(standIn);
  });

  it("is refused once any part of it was edited", () => {
    const text = standInText(FRAME);
    const name = standInName(FRAME.path);
    const lines = text.split("\n");
    const edits = [
      `${text}more\n`,
      text.replace("not on this machine", "not here"),
      text.replace("812", "813"),
      text.replace('"size":', '"size": '),
      [lines[0], lines[1], lines[2], lines[3]].join("\n"),
      [`${lines[0]}\r`, ...lines.slice(1)].join("\n"),
      "",
    ];
    for (const edited of edits) expect(parseStandIn(name, edited)).toBeUndefined();
  });

  it("is refused under another name than its own: a renamed stand-in stands for nothing", () => {
    const text = standInText(FRAME);
    expect(parseStandIn(standInName("frames/0413.png"), text)).toBeUndefined();
    expect(parseStandIn("frames/0412.png", text)).toBeUndefined();
    expect(parseStandIn(`${standInName(FRAME.path)}.txt`, text)).toBeUndefined();
  });

  it("never stands for a path the folder doesn't carry", () => {
    for (const path of ["../outside", "a/../b", ".env", "keys/.ssh/id", ".gram-x", "a.gram-remote"])
      expect(read({ ...FRAME, path })).toBeUndefined();
  });

  it("is refused when its fields are out of range", () => {
    for (const odd of [
      { sha256: "A".repeat(64) },
      { sha256: "a".repeat(63) },
      { size: -1 },
      { size: 1.5 },
      { size: 2 ** 40 },
      { mtimeMs: -1 },
      { version: -3 },
    ])
      expect(read({ ...FRAME, ...odd })).toBeUndefined();
  });

  it("reads back for the longest path the folder carries, in any script", () => {
    const path = `${"日本/".repeat(340)}語言`;
    expect(path.length).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(standInText({ ...FRAME, path }))).toBeLessThanOrEqual(
      STAND_IN_MAX_BYTES,
    );
    expect(read({ ...FRAME, path })?.path).toBe(path);
  });
});
