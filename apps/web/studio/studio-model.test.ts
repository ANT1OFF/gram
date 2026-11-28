import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { PEBBLE } from "@/companion/companion-skin";
import { PRESETS_MAX, SHIPPED_PRESETS } from "@/companion/presets/presets";

import {
  copyOfSkin,
  freeId,
  hasRoom,
  movedSkin,
  newSkin,
  presetsText,
  skinsOfText,
  startingSet,
  withoutSkin,
  withSkin,
  withSkinAfter,
} from "./studio-model";

const [a, b, c] = SHIPPED_PRESETS;
if (a === undefined || b === undefined || c === undefined) throw new Error("needs three presets");
const set = [a, b, c];
const ids = (skins: readonly { id: string }[]) => skins.map((skin) => skin.id);

describe("the studio's set", () => {
  it("is the text of the file, which reads back as the same set", () => {
    const text = presetsText(set);
    expect(text.endsWith("\n")).toBe(true);
    expect(skinsOfText(text)).toEqual(set);
    expect(skinsOfText("not json")).toEqual([]);
  });

  it("is how the file Gram ships is written, so a first save changes nothing", () => {
    const raw = readFileSync(
      new URL("../src/companion/presets/companion-presets.json", import.meta.url),
      "utf8",
    );
    expect(presetsText(SHIPPED_PRESETS)).toBe(raw);
  });

  it("starts from the draft when it reads, else from what Gram ships", () => {
    expect(startingSet(set, presetsText([b]))).toEqual([b]);
    expect(startingSet(set, "broken")).toEqual(set);
    expect(startingSet(set, null)).toEqual(set);
  });

  it("finds ids that are free", () => {
    expect(freeId(set, "fresh")).toBe("fresh");
    expect(freeId(set, a.id)).toBe(`${a.id}-2`);
    expect(freeId([...set, { ...a, id: `${a.id}-2` }], a.id)).toBe(`${a.id}-3`);
  });

  it("replaces, adds after, removes and moves", () => {
    const renamed = { ...b, name: "Other" };
    expect(withSkin(set, b.id, renamed)[1]?.name).toBe("Other");
    expect(withSkin(set, "none", renamed)).toHaveLength(4);
    expect(ids(withSkinAfter(set, a.id, renamed))).toEqual([a.id, b.id, b.id, c.id]);
    expect(ids(withoutSkin(set, b.id))).toEqual([a.id, c.id]);
    expect(withoutSkin([a], a.id)).toEqual([a]);
    expect(ids(movedSkin(set, c.id, -1))).toEqual([a.id, c.id, b.id]);
    expect(ids(movedSkin(set, a.id, -1))).toEqual(ids(set));
    expect(ids(movedSkin(set, a.id, 9))).toEqual([b.id, c.id, a.id]);
  });

  it("makes copies and new skins under free ids", () => {
    const copy = copyOfSkin(set, a);
    expect(set.some((skin) => skin.id === copy.id)).toBe(false);
    expect(copy.name).toBe(`${a.name} copy`.slice(0, 40));
    const fresh = newSkin(set);
    expect(fresh.renderer).toEqual(PEBBLE.renderer);
    expect(set.some((skin) => skin.id === fresh.id)).toBe(false);
  });

  it("has room until the most Gram ships", () => {
    expect(hasRoom(set)).toBe(true);
    expect(hasRoom(Array.from({ length: PRESETS_MAX }, () => a))).toBe(false);
  });
});
