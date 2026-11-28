import { describe, expect, it } from "vitest";

import { decodeCompanionSkin, type CompanionSkinV2 } from "./companion-skin.ts";

const params: CompanionSkinV2 = {
  schema: "gram.companion-skin/2",
  id: "moss",
  name: "Moss",
  avatar: { shape: "circle", size: 40 },
  renderer: {
    kind: "params",
    params: { shape: "blob", eyes: "dot", mouth: "smile", accessory: "leaf", mark: "none" },
  },
  motion: { intensity: "calm" },
  colours: { body: "accent", ink: "on-accent" },
  glass: { tint: "surface-3", alpha: 0.6, blur: 20, radius: 18 },
};

const v1 = {
  schema: "gram.companion-skin/1",
  id: "pebble-old",
  name: "Pebble",
  avatar: { shape: "circle", size: 40 },
  faces: {
    idle: { body: "fg", mark: { shape: "dot", fill: "surface-1" }, motion: "none" },
    working: { body: "fg", mark: { shape: "square", fill: "accent" }, motion: "glow" },
  },
  glass: { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 },
};

const refused = (value: unknown) => {
  const decoded = decodeCompanionSkin(value);
  expect(decoded.ok).toBe(false);
  return decoded.ok ? [] : decoded.problems;
};

describe("gram.companion-skin/2", () => {
  it("reads a parameter skin as it is", () => {
    expect(decodeCompanionSkin(params)).toEqual({ ok: true, skin: params, upgraded: false });
  });

  it("upgrades a /1 skin to a faces renderer that falls back to Pebble", () => {
    const decoded = decodeCompanionSkin(v1);
    expect(decoded.ok && decoded.upgraded).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.skin.schema).toBe("gram.companion-skin/2");
    expect(decoded.skin.renderer).toEqual({ kind: "faces", faces: v1.faces });
    expect(decoded.skin.fallback).toBe("pebble");
    const rounded = decodeCompanionSkin({ ...v1, avatar: { shape: "rounded", size: 40 } });
    expect(rounded.ok && rounded.skin.avatar.shape).toBe("squircle");
  });

  it("refuses a field it doesn't know rather than dropping it", () => {
    refused({ ...params, script: "alert(1)" });
    refused({ ...v1, onload: "x" });
  });

  it("refuses remapping the needs and error colours", () => {
    refused({ ...params, colours: { needs_mark: "accent" } });
    refused({ ...params, colours: { danger: "fg" } });
  });

  it("refuses colour values in place of token roles", () => {
    refused({ ...params, colours: { body: "#ff0000" } });
    refused({ ...params, glass: { ...params.glass, tint: "red" } });
  });

  it("refuses sizes and glass outside their bounds", () => {
    refused({ ...params, avatar: { shape: "circle", size: 120 } });
    refused({ ...params, glass: { ...params.glass, alpha: 0.1 } });
  });

  it("refuses an asset reference the skin doesn't carry, or of the wrong kind", () => {
    expect(
      refused({ ...params, renderer: { kind: "faces", faces: { idle: { svg: "face" } } } }),
    ).toEqual([expect.stringContaining('"face"')]);
    refused({
      ...params,
      renderer: { kind: "rive", file: "face", stateMachine: "Main" },
      assets: { face: { kind: "svg", svg: "<svg/>" } },
    });
  });

  it("refuses more assets than the cap", () => {
    const assets = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [`a${i}`, { kind: "svg", svg: "<svg/>" }]),
    );
    refused({ ...params, assets });
  });

  it("refuses Lottie for now and anything that isn't a skin", () => {
    refused({
      ...params,
      renderer: { kind: "lottie", file: "anim", stateMachine: "Main" },
      assets: { anim: { kind: "svg", svg: "<svg/>" } },
    });
    refused({ ...params, schema: "gram.companion-skin/3" });
    refused("pebble");
    refused(null);
  });
});
