// @vitest-environment happy-dom
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { BUILT_IN_SKINS } from "./companion-skin";
import { skinContrastProblems } from "./skin-contrast";
import { importSkinFile, importSkinValue } from "./skin-import";
import { sanitizeSvg } from "./svg-sanitize";

const options = { rive: false, taken: new Set(BUILT_IN_SKINS.map((s) => s.id)) };

const face = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">${body}</svg>`;

const svgSkin = (svg: string, extra: Record<string, unknown> = {}) => ({
  schema: "gram.companion-skin/2",
  id: "moss",
  name: "Moss",
  avatar: { shape: "circle", size: 40 },
  renderer: { kind: "faces", faces: { idle: { svg: "idle" } } },
  motion: { intensity: "calm" },
  colours: {},
  glass: { tint: "surface-3", alpha: 0.6, blur: 20, radius: 18 },
  assets: { idle: { kind: "svg", svg } },
  ...extra,
});

const GREEN = face('<circle cx="20" cy="20" r="18" fill="#2f9e44"/>');

describe("the SVG sanitiser", () => {
  it.each([
    ["a script", face('<script>alert(1)</script><circle r="4"/>')],
    ["an event handler", face('<circle r="4" onclick="alert(1)"/>')],
    ["a javascript: link", face('<a href="javascript:alert(1)"><circle r="4"/></a>')],
    ["a link out", face('<a href="https://example.test/x"><circle r="4"/></a>')],
    ["a fetched paint", face('<circle r="4" fill="url(https://example.test/p.svg#g)"/>')],
    ["a fetched style", face('<circle r="4" style="fill:url(https://example.test/p)"/>')],
    ["a linked image", face('<image href="https://example.test/a.png" width="4" height="4"/>')],
    [
      "an animated link",
      face('<a href="#x"><animate attributeName="href" to="javascript:alert(1)"/></a>'),
    ],
    ["entities", `<!DOCTYPE svg [<!ENTITY a "x">]>${face("<circle r='4'/>")}`],
  ])("refuses %s", (_what, svg) => {
    expect(sanitizeSvg(svg).ok).toBe(false);
  });

  it("removes what it only can't draw, and says so", () => {
    const clean = sanitizeSvg(
      face('<style>circle{fill:red}</style><metadata>x</metadata><circle r="4"/>'),
    );
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    expect(clean.svg).not.toContain("<style");
    expect(clean.removed).toEqual(expect.arrayContaining(["<style>", "<metadata>"]));
  });

  it("keeps SMIL and links inside the file", () => {
    const clean = sanitizeSvg(
      face(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="#2f9e44"/></linearGradient></defs><circle r="4" fill="url(#g)"><animate attributeName="r" values="4;5;4" dur="2s"/></circle>',
      ),
    );
    expect(clean.ok).toBe(true);
    if (clean.ok) expect(clean.svg).toContain("animate");
  });

  it("needs a viewBox and bounds the file", () => {
    expect(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>').ok).toBe(
      false,
    );
    expect(sanitizeSvg(face('<circle r="1"/>'.repeat(2001))).ok).toBe(false);
    const deep = `${"<g>".repeat(40)}<circle r="1"/>${"</g>".repeat(40)}`;
    expect(sanitizeSvg(face(deep)).ok).toBe(false);
  });
});

describe("importing a skin", () => {
  it("offers a clean SVG skin as a preview with what it checked", () => {
    const report = importSkinValue(svgSkin(GREEN), options);
    expect(report.problems).toEqual([]);
    expect(report.skin?.id).toBe("moss");
    expect(report.checked.length).toBeGreaterThan(2);
  });

  it("refuses a skin whose SVG carries a script, naming the file", () => {
    const report = importSkinValue(svgSkin(face('<circle r="4" onload="fetch(1)"/>')), options);
    expect(report.skin).toBeUndefined();
    expect(report.problems[0]).toMatch(/^idle\.svg: .*handler/u);
  });

  it("refuses a face that can't be seen on the glass, naming the state and mode", () => {
    const report = importSkinValue(
      svgSkin(face('<circle r="18" cx="20" cy="20" fill="#1c1c1c"/>')),
      options,
    );
    expect(report.skin).toBeUndefined();
    expect(report.problems.join(" ")).toMatch(/idle face .* dark mode/u);
  });

  it("keeps the built-ins readable in both modes", () => {
    for (const skin of BUILT_IN_SKINS) expect(skinContrastProblems(skin, {}), skin.id).toEqual([]);
  });

  it("saves under a free id when the skin's own is taken", () => {
    const report = importSkinValue(svgSkin(GREEN, { id: "pebble" }), options);
    expect(report.skin?.id).toBe("pebble-2");
  });

  it("reads a .gramskin archive, and lists files it ignored", () => {
    const { assets: _inline, ...manifest } = svgSkin(GREEN);
    const bytes = zipSync({
      "skin.json": strToU8(JSON.stringify(manifest)),
      "faces/idle.svg": strToU8(GREEN),
      "notes/readme.txt": strToU8("hello"),
    });
    const report = importSkinFile({ name: "moss.gramskin", bytes }, options);
    expect(report.problems).toEqual([]);
    expect(report.skin?.assets?.["idle"]?.kind).toBe("svg");
    expect(report.removed.join(" ")).toContain("notes/readme.txt");
  });

  it("refuses an archive with too many files", () => {
    const files: Record<string, Uint8Array> = { "skin.json": strToU8("{}") };
    for (let i = 0; i < 20; i += 1) files[`faces/f${i}.svg`] = strToU8(GREEN);
    expect(
      importSkinFile({ name: "x.gramskin", bytes: zipSync(files) }, options).problems[0],
    ).toMatch(/more than/u);
  });

  it("refuses Rive unless this build draws it, and anything that isn't a .riv", () => {
    const riv = new Uint8Array([0x52, 0x49, 0x56, 0x45, 7, 0, 1]);
    expect(importSkinFile({ name: "bot.riv", bytes: riv }, options).problems).toEqual([
      "Rive skins are off in this build.",
    ]);
    const rive = { ...options, rive: true };
    expect(importSkinFile({ name: "bot.riv", bytes: riv }, rive).skin?.renderer.kind).toBe("rive");
    const fake = strToU8("<svg/>");
    expect(importSkinFile({ name: "bot.riv", bytes: fake }, rive).problems[0]).toMatch(
      /isn't a Rive file/u,
    );
    const big = new Uint8Array(300 * 1024);
    big.set(riv);
    expect(importSkinFile({ name: "bot.riv", bytes: big }, rive).skin).toBeUndefined();
  });

  it("refuses files over the cap and text that isn't a skin", () => {
    expect(
      importSkinFile({ name: "x.json", bytes: new Uint8Array(600 * 1024) }, options).skin,
    ).toBeUndefined();
    expect(importSkinFile({ name: "x.json", bytes: strToU8("nope") }, options).problems).toEqual([
      "It isn't valid JSON.",
    ]);
  });
});
