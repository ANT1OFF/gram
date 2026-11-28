import {
  COMPANION_ASSETS_MAX,
  COMPANION_RIV_MAX,
  COMPANION_SKIN_MAX,
  COMPANION_STATE_PRIORITY,
  COMPANION_SVG_MAX,
  decodeCompanionSkin,
  type CompanionAsset,
  type CompanionMarkFace,
  type CompanionSvgFace,
  type CompanionState,
} from "@gram/contracts";
import { strFromU8, unzipSync } from "fflate";

import type { CompanionSkin } from "./companion-skin";
import { skinContrastProblems, svgColours } from "./skin-contrast";
import { sanitizeSvg } from "./svg-sanitize";

/** What an import checked, removed and refused, and the skin when it may be applied. */
export interface SkinImportReport {
  /** Present only when nothing was refused: still a preview until the person applies it. */
  readonly skin?: CompanionSkin;
  readonly checked: readonly string[];
  readonly removed: readonly string[];
  readonly problems: readonly string[];
}

/** What the import may accept and must avoid. */
export interface SkinImportOptions {
  /** Rive skins are drawn in this build (`VITE_COMPANION_RIVE`). */
  readonly rive: boolean;
  /** Ids already in use: built-ins, an embedder's and the person's own. */
  readonly taken: ReadonlySet<string>;
}

const refuse = (
  problems: readonly string[],
  checked: readonly string[] = [],
): SkinImportReport => ({
  checked,
  removed: [],
  problems,
});

const RIVE_MAGIC = [0x52, 0x49, 0x56, 0x45];

const isRiv = (bytes: Uint8Array) => RIVE_MAGIC.every((byte, i) => bytes[i] === byte);

const toBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/** The bytes a `riv` asset holds. */
export const rivBytes = (asset: Extract<CompanionAsset, { kind: "riv" }>): Uint8Array =>
  Uint8Array.from(atob(asset.base64), (c) => c.charCodeAt(0));

const ASSET_FILE = /^(?:(?:faces|tools)\/)?([a-z0-9][a-z0-9-]{0,39})\.(svg|riv)$/u;

function unpack(bytes: Uint8Array):
  | {
      readonly ok: true;
      readonly json: string;
      readonly assets: Record<string, CompanionAsset>;
      readonly removed: string[];
    }
  | { readonly ok: false; readonly problems: string[] } {
  let files: Record<string, Uint8Array>;
  let total = 0;
  try {
    let count = 0;
    files = unzipSync(bytes, {
      filter: (file) => {
        count += 1;
        total += file.originalSize;
        if (count > COMPANION_ASSETS_MAX + 1) throw new Error("files");
        if (total > COMPANION_SKIN_MAX * 2) throw new Error("size");
        return !file.name.endsWith("/");
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    return {
      ok: false,
      problems: [
        reason === "files"
          ? `It holds more than ${COMPANION_ASSETS_MAX + 1} files.`
          : reason === "size"
            ? "It unpacks to more than 1 MB."
            : "It isn't a readable .gramskin archive.",
      ],
    };
  }
  const json = files["skin.json"];
  if (json === undefined) return { ok: false, problems: ["It has no skin.json."] };
  const assets: Record<string, CompanionAsset> = {};
  const removed: string[] = [];
  for (const [name, data] of Object.entries(files)) {
    if (name === "skin.json") continue;
    const match = ASSET_FILE.exec(name);
    if (match === null) {
      removed.push(name);
      continue;
    }
    const [, id, ext] = match;
    if (ext === "svg") {
      if (data.length > COMPANION_SVG_MAX)
        return { ok: false, problems: [`${name} is over ${COMPANION_SVG_MAX / 1024} KB.`] };
      assets[id!] = { kind: "svg", svg: strFromU8(data) };
    } else {
      if (data.length > COMPANION_RIV_MAX)
        return { ok: false, problems: [`${name} is over ${COMPANION_RIV_MAX / 1024} KB.`] };
      assets[id!] = { kind: "riv", base64: toBase64(data) };
    }
  }
  return { ok: true, json: strFromU8(json), assets, removed };
}

const freeId = (id: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(id)) return id;
  for (let n = 2; ; n += 1) {
    const next = `${id.slice(0, 36)}-${n}`;
    if (!taken.has(next)) return next;
  }
};

/**
 * `value` (a skin's JSON, its assets inline) checked as an import: the schema, strictly; every SVG
 * through the sanitiser; Rive only where this build draws it, and only real `.riv` files within
 * the caps; and 3:1 against the glass in both modes. Nothing is applied: the report's skin is a
 * preview the person still has to apply.
 */
export function importSkinValue(
  value: unknown,
  options: SkinImportOptions,
  carried: { readonly removed?: readonly string[]; readonly checked?: readonly string[] } = {},
): SkinImportReport {
  const decoded = decodeCompanionSkin(value);
  if (!decoded.ok) return refuse(decoded.problems, carried.checked);
  const checked = [...(carried.checked ?? [])];
  const removed = [...(carried.removed ?? [])];
  checked.push(
    decoded.upgraded
      ? "Read as gram.companion-skin/1 and upgraded to /2."
      : "Matches gram.companion-skin/2, with no fields it doesn't know.",
  );
  const { skin } = decoded;
  if (skin.renderer.kind === "rive" && !options.rive)
    return refuse(["Rive skins are off in this build."], checked);

  const assets: Record<string, CompanionAsset> = {};
  const problems: string[] = [];
  let svgs = 0;
  for (const [id, asset] of Object.entries(skin.assets ?? {})) {
    if (asset.kind === "riv") {
      const bytes = rivBytes(asset);
      if (bytes.length > COMPANION_RIV_MAX)
        problems.push(`${id}.riv is over ${COMPANION_RIV_MAX / 1024} KB.`);
      else if (!isRiv(bytes)) problems.push(`${id}.riv isn't a Rive file.`);
      assets[id] = asset;
      continue;
    }
    const clean = sanitizeSvg(asset.svg);
    if (!clean.ok) {
      problems.push(...clean.problems.map((problem) => `${id}.svg: ${problem}`));
      continue;
    }
    svgs += 1;
    removed.push(...clean.removed.map((what) => `${what} from ${id}.svg`));
    assets[id] = { kind: "svg", svg: clean.svg };
  }
  if (problems.length > 0) return refuse(problems, checked);
  if (svgs > 0)
    checked.push(
      `${svgs} SVG ${svgs === 1 ? "file has" : "files have"} no script and fetch nothing.`,
    );

  const svgFaces: Partial<Record<CompanionState, readonly string[]>> = {};
  if (skin.renderer.kind === "faces") {
    const faces: Partial<Record<CompanionState, CompanionMarkFace | CompanionSvgFace>> =
      skin.renderer.faces;
    for (const state of COMPANION_STATE_PRIORITY) {
      const face = faces[state];
      if (face !== undefined && "svg" in face) {
        const asset = assets[face.svg];
        if (asset?.kind === "svg") svgFaces[state] = svgColours(asset.svg);
      }
    }
  }
  const readable = skinContrastProblems(skin, svgFaces);
  if (readable.length > 0) return refuse(readable, checked);
  checked.push("Keeps 3:1 against the glass in light and dark.");
  if (skin.renderer.kind === "rive")
    checked.push(
      "Rive draws with the lite runtime, which runs no scripts; it falls back to Pebble if it fails to load in 1 s.",
    );

  const id = freeId(skin.id, options.taken);
  if (id !== skin.id) checked.push(`Its id "${skin.id}" is taken, so it is saved as "${id}".`);
  const result: CompanionSkin = {
    ...skin,
    id,
    ...(Object.keys(assets).length === 0 ? {} : { assets }),
  };
  if (JSON.stringify(result).length > COMPANION_SKIN_MAX)
    return refuse([`It is over ${COMPANION_SKIN_MAX / 1024} KB.`], checked);
  checked.push("Within the size caps.");
  return { skin: result, checked, removed, problems: [] };
}

/**
 * A file the person picked, as an import: a `.gramskin` archive (`skin.json` with `faces/`,
 * `tools/` and `.riv` files), a skin's JSON with its SVGs inline, or a bare `.riv`.
 */
export function importSkinFile(
  file: { readonly name: string; readonly bytes: Uint8Array },
  options: SkinImportOptions,
): SkinImportReport {
  const { name, bytes } = file;
  if (bytes.length > COMPANION_SKIN_MAX)
    return refuse([`It is over ${COMPANION_SKIN_MAX / 1024} KB.`]);
  if (/\.riv$/iu.test(name)) {
    if (!options.rive) return refuse(["Rive skins are off in this build."]);
    const id = (
      name
        .replace(/\.riv$/iu, "")
        .toLowerCase()
        .replace(/[^a-z0-9-]+/gu, "-")
        .replace(/^-+/u, "") || "rive"
    ).slice(0, 40);
    return importSkinValue(
      {
        schema: "gram.companion-skin/2",
        id,
        name: name.replace(/\.riv$/iu, "").slice(0, 40) || "Rive",
        avatar: { shape: "circle", size: 40 },
        renderer: {
          kind: "rive",
          file: "avatar",
          stateMachine: "State Machine 1",
          viewModel: "GramCompanion",
        },
        fallback: "pebble",
        motion: { intensity: "calm" },
        colours: {},
        glass: { tint: "surface-3", alpha: 0.58, blur: 22, radius: 18 },
        assets: { avatar: { kind: "riv", base64: toBase64(bytes) } },
      },
      options,
    );
  }
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  let text: string;
  let assets: Record<string, CompanionAsset> = {};
  let removed: string[] = [];
  if (zipped) {
    const unpacked = unpack(bytes);
    if (!unpacked.ok) return refuse(unpacked.problems);
    ({ json: text, assets, removed } = unpacked);
  } else text = strFromU8(bytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse(["It isn't valid JSON."]);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return refuse(["It isn't a skin."]);
  const inline = "assets" in value && typeof value.assets === "object" ? value.assets : {};
  const clash = Object.keys(assets).filter((id) => inline !== null && id in inline);
  if (clash.length > 0) return refuse([`${clash.join(", ")} is both a file and inline.`]);
  return importSkinValue(
    Object.keys(assets).length === 0 ? value : { ...value, assets: { ...inline, ...assets } },
    options,
    { removed: removed.map((path) => `${path} (not a face, tool or .riv)`) },
  );
}
