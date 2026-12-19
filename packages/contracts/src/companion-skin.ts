import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { CompanionKit, KitRole, kitHitShape } from "./companion-kit.ts";
import { kitProblems } from "./companion-kit-rules.ts";

/**
 * A palette token a skin may paint with, by its name without `--`. A skin names roles, never
 * colour values, so it follows the person's palette, accent and mode.
 */
export const CompanionTokenRole = Schema.Literals([
  "fg",
  "fg-muted",
  "surface-1",
  "surface-3",
  "accent",
  "accent-text",
  "on-accent",
  "danger",
  "status-needs-mark",
]);
export type CompanionTokenRole = typeof CompanionTokenRole.Type;

/**
 * What the companion is doing, one at a time. When several hold, the first of
 * `COMPANION_STATE_PRIORITY` wins.
 */
export const CompanionState = Schema.Literals(["idle", "working", "needs", "reply", "error"]);
export type CompanionState = typeof CompanionState.Type;

/** Which state shows when several hold: its own thread failing outranks an ask, and so on. */
export const COMPANION_STATE_PRIORITY: readonly CompanionState[] = [
  "error",
  "needs",
  "reply",
  "working",
  "idle",
];

/** The kind of tool under way, for the tool badge and a renderer's `tool` input. */
export const CompanionToolKind = Schema.Literals([
  "terminal",
  "search",
  "file",
  "worker",
  "web",
  "other",
]);
export type CompanionToolKind = typeof CompanionToolKind.Type;

/** Named keyframes Gram ships; a skin picks from these and writes no CSS of its own. */
export const CompanionMotionPreset = Schema.Literals(["none", "glow", "blink", "breathe", "nudge"]);
export type CompanionMotionPreset = typeof CompanionMotionPreset.Type;

/** How much a skin moves. It can only lower Settings → Motion, never raise it. */
export const CompanionMotionIntensity = Schema.Literals(["still", "calm", "lively"]);
export type CompanionMotionIntensity = typeof CompanionMotionIntensity.Type;

/** An asset's name inside a skin: lower-case letters, digits and dashes. */
export const CompanionAssetId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/));

/** A skin's id: what pickers, settings and embedders name it by. */
export const CompanionSkinId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/));

const RiveName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 _-]{1,64}$/));

/** The most an inline SVG may hold, in characters. */
export const COMPANION_SVG_MAX = 64 * 1024;
/** The most a `.riv` file may hold, in bytes. */
export const COMPANION_RIV_MAX = 256 * 1024;
/** The most a whole skin may hold, in bytes of its JSON. */
export const COMPANION_SKIN_MAX = 512 * 1024;
/** The most assets a skin may carry. */
export const COMPANION_ASSETS_MAX = 16;

/** A version 1 face: the body and the mark inside it. */
export const CompanionMarkFace = Schema.Struct({
  body: CompanionTokenRole,
  mark: Schema.Struct({
    shape: Schema.Literals(["dot", "square"]),
    fill: CompanionTokenRole,
  }),
  motion: CompanionMotionPreset,
});
export type CompanionMarkFace = typeof CompanionMarkFace.Type;

/** A face drawn from one of the skin's SVG assets. */
export const CompanionSvgFace = Schema.Struct({ svg: CompanionAssetId });
export type CompanionSvgFace = typeof CompanionSvgFace.Type;

const Face = Schema.Union([CompanionMarkFace, CompanionSvgFace]);

/** A tier 2 avatar: the parts Gram's own SVG renderer draws, with no files of the skin's. */
export const CompanionAvatarParams = Schema.Struct({
  shape: Schema.Literals(["circle", "squircle", "square", "blob"]),
  eyes: Schema.Literals(["dot", "line", "arc", "none"]),
  mouth: Schema.Literals(["none", "smile", "flat"]),
  accessory: Schema.Literals(["none", "antenna", "leaf", "headphones"]),
  /** `state` draws a dot at rest and a square at work; `cross` is Gram's mark, two woven strokes. */
  mark: Schema.Literals(["state", "cross", "none"]),
});
export type CompanionAvatarParams = typeof CompanionAvatarParams.Type;

/** An asset a skin carries inside itself. Nothing is ever fetched. */
export const CompanionAsset = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("svg"),
    svg: Schema.String.check(Schema.isMaxLength(COMPANION_SVG_MAX)),
  }),
  Schema.Struct({
    kind: Schema.Literal("riv"),
    base64: Schema.String.check(
      Schema.isMaxLength(Math.ceil(COMPANION_RIV_MAX / 3) * 4),
      Schema.isPattern(/^[A-Za-z0-9+/]*={0,2}$/),
    ),
  }),
]);
export type CompanionAsset = typeof CompanionAsset.Type;

/** How a skin is drawn. */
export const CompanionRenderer = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("faces"),
    faces: Schema.Struct({
      idle: Face,
      working: Schema.optionalKey(Face),
      needs: Schema.optionalKey(Face),
      reply: Schema.optionalKey(Face),
      error: Schema.optionalKey(Face),
    }),
  }),
  Schema.Struct({ kind: Schema.Literal("params"), params: CompanionAvatarParams }),
  Schema.Struct({ kind: Schema.Literal("kit"), kit: CompanionKit }),
  Schema.Struct({ kind: Schema.Literal("dots"), figure: Schema.Literal("mote") }),
  Schema.Struct({
    kind: Schema.Literal("rive"),
    file: CompanionAssetId,
    artboard: Schema.optionalKey(RiveName),
    stateMachine: RiveName,
    viewModel: Schema.optionalKey(Schema.Literal("GramCompanion")),
  }),
  Schema.Struct({ kind: Schema.Literal("lottie"), file: CompanionAssetId, stateMachine: RiveName }),
]);
export type CompanionRenderer = typeof CompanionRenderer.Type;

/** The colours a skin may choose. Needs and error keep their own: amber and red mean one thing. */
export const CompanionColours = Schema.Struct({
  body: Schema.optionalKey(CompanionTokenRole),
  ink: Schema.optionalKey(CompanionTokenRole),
  accent: Schema.optionalKey(CompanionTokenRole),
  /** A kit's outline; ink when left out. Kit skins only. */
  outline: Schema.optionalKey(KitRole),
  /** A kit's texture; ink when left out. Kit skins only. */
  texture: Schema.optionalKey(KitRole),
  /** A kit's accessory structure (stems, bands, caps); `fg-muted` when left out. Kit skins only. */
  accessory: Schema.optionalKey(KitRole),
});
export type CompanionColours = typeof CompanionColours.Type;

/** The glass the dropdown, hint and drops are drawn in. */
export const CompanionGlass = Schema.Struct({
  tint: Schema.Union([CompanionTokenRole, Schema.Literal("none")]),
  alpha: Schema.Number.check(Schema.isBetween({ minimum: 0.4, maximum: 1 })),
  blur: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 32 })),
  radius: Schema.Number.check(Schema.isBetween({ minimum: 8, maximum: 28 })),
});
export type CompanionGlass = typeof CompanionGlass.Type;

const AvatarSize = Schema.Int.check(Schema.isBetween({ minimum: 32, maximum: 56 }));

const AvatarV1 = Schema.Struct({
  shape: Schema.Literals(["circle", "rounded", "square"]),
  size: AvatarSize,
});

const Avatar = Schema.Struct({
  shape: Schema.Literals(["circle", "squircle", "square"]),
  size: AvatarSize,
});

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

/** `gram.companion-skin/1`: Pebble's shape, a mark face per state. Read, then upgraded to /2. */
export const CompanionSkinV1 = Schema.Struct({
  schema: Schema.Literal("gram.companion-skin/1"),
  id: CompanionSkinId,
  name: Name,
  avatar: AvatarV1,
  faces: Schema.Struct({
    idle: CompanionMarkFace,
    working: Schema.optionalKey(CompanionMarkFace),
    needs: Schema.optionalKey(CompanionMarkFace),
    error: Schema.optionalKey(CompanionMarkFace),
  }),
  motion: Schema.optionalKey(Schema.Struct({ intensity: CompanionMotionIntensity })),
  glass: CompanionGlass,
});
export type CompanionSkinV1 = typeof CompanionSkinV1.Type;

/**
 * `gram.companion-skin/2` (docs/design/mocks/companion-mode/kit.md): how the companion looks, never
 * how it works. A renderer, a fallback for when it can't draw, motion that can only calm Settings,
 * colour roles and the glass.
 */
export const CompanionSkinV2 = Schema.Struct({
  schema: Schema.Literal("gram.companion-skin/2"),
  id: CompanionSkinId,
  name: Name,
  avatar: Avatar,
  renderer: CompanionRenderer,
  fallback: Schema.optionalKey(
    Schema.Union([
      Schema.Literal("pebble"),
      Schema.Struct({ kind: Schema.Literal("params"), params: CompanionAvatarParams }),
    ]),
  ),
  motion: Schema.Struct({ intensity: CompanionMotionIntensity }),
  colours: CompanionColours,
  tools: Schema.optionalKey(
    Schema.Struct({
      terminal: Schema.optionalKey(CompanionAssetId),
      search: Schema.optionalKey(CompanionAssetId),
      file: Schema.optionalKey(CompanionAssetId),
      worker: Schema.optionalKey(CompanionAssetId),
      web: Schema.optionalKey(CompanionAssetId),
      other: Schema.optionalKey(CompanionAssetId),
    }),
  ),
  glass: CompanionGlass,
  assets: Schema.optionalKey(Schema.Record(CompanionAssetId, CompanionAsset)),
});
export type CompanionSkinV2 = typeof CompanionSkinV2.Type;

/** A skin as written by the AI helper from a description: tier 2 only, so always drawable. */
export const DescribedCompanionSkin = Schema.Struct({
  name: Name,
  params: CompanionAvatarParams,
  colours: CompanionColours,
  motion: CompanionMotionIntensity,
});
export type DescribedCompanionSkin = typeof DescribedCompanionSkin.Type;

/** A version 1 skin as version 2: its mark faces become a `faces` renderer. */
export const upgradeCompanionSkin = (skin: CompanionSkinV1): CompanionSkinV2 => ({
  schema: "gram.companion-skin/2",
  id: skin.id,
  name: skin.name,
  avatar: {
    shape: skin.avatar.shape === "rounded" ? "squircle" : skin.avatar.shape,
    size: skin.avatar.size,
  },
  renderer: { kind: "faces", faces: skin.faces },
  fallback: "pebble",
  motion: skin.motion ?? { intensity: "calm" },
  colours: {},
  glass: skin.glass,
});

const strict = { onExcessProperty: "error" } as const;

const firstLines = (message: string): string => message.split("\n").slice(0, 4).join(" ").trim();

/** What in a decoded skin refers to something it doesn't carry, or carries too much. */
export const companionSkinProblems = (skin: CompanionSkinV2): string[] => {
  const assets = skin.assets ?? {};
  const problems: string[] = [];
  const ids = Object.keys(assets);
  if (ids.length > COMPANION_ASSETS_MAX)
    problems.push(`It carries ${ids.length} assets; at most ${COMPANION_ASSETS_MAX} are allowed.`);
  const need = (id: string, kind: CompanionAsset["kind"], where: string) => {
    const asset = assets[id];
    if (asset === undefined) problems.push(`${where} names the asset "${id}", which isn't in it.`);
    else if (asset.kind !== kind)
      problems.push(`${where} needs a ${kind} asset; "${id}" isn't one.`);
  };
  const { renderer } = skin;
  if (renderer.kind === "faces")
    for (const [state, face] of Object.entries(renderer.faces))
      if (face !== undefined && "svg" in face) need(face.svg, "svg", `The ${state} face`);
  if (renderer.kind === "rive") need(renderer.file, "riv", "The Rive renderer");
  if (renderer.kind === "lottie") problems.push("Lottie skins aren't supported yet.");
  if (renderer.kind === "kit") {
    problems.push(...kitProblems(renderer.kit, skin.motion.intensity));
    const hit = kitHitShape(renderer.kit.body.kind);
    if (skin.avatar.shape !== hit)
      problems.push(`A ${renderer.kit.body.kind} body needs avatar.shape "${hit}".`);
    for (const key of ["body", "ink", "accent"] as const) {
      const role = skin.colours[key];
      if (role === "danger" || role === "status-needs-mark")
        problems.push("Needs and error colours can't be remapped.");
    }
  } else
    for (const key of ["outline", "texture", "accessory"] as const)
      if (skin.colours[key] !== undefined)
        problems.push(`The ${key} colour applies only to kit skins.`);
  for (const [kind, id] of Object.entries(skin.tools ?? {}))
    if (id !== undefined) need(id, "svg", `The ${kind} tool badge`);
  return problems;
};

/**
 * `value` as a version 2 skin, or why it isn't one. A version 1 skin is upgraded. Strict: a field
 * the schema doesn't name is refused rather than dropped, so nobody believes a part was applied
 * that this version doesn't draw.
 */
export const decodeCompanionSkin = (
  value: unknown,
):
  | { readonly ok: true; readonly skin: CompanionSkinV2; readonly upgraded: boolean }
  | { readonly ok: false; readonly problems: readonly string[] } => {
  const schema =
    typeof value === "object" && value !== null && "schema" in value ? value.schema : undefined;
  if (schema === "gram.companion-skin/1") {
    const v1 = Schema.decodeUnknownResult(CompanionSkinV1, strict)(value);
    if (Result.isFailure(v1)) return { ok: false, problems: [firstLines(v1.failure.message)] };
    return { ok: true, skin: upgradeCompanionSkin(v1.success), upgraded: true };
  }
  if (schema !== "gram.companion-skin/2")
    return {
      ok: false,
      problems: ['It isn\'t a companion skin: "schema" must be "gram.companion-skin/2" or "/1".'],
    };
  const v2 = Schema.decodeUnknownResult(CompanionSkinV2, strict)(value);
  if (Result.isFailure(v2)) return { ok: false, problems: [firstLines(v2.failure.message)] };
  const problems = companionSkinProblems(v2.success);
  return problems.length === 0
    ? { ok: true, skin: v2.success, upgraded: false }
    : { ok: false, problems };
};

/**
 * The colour an SVG drawn as an `<img>` paints `currentColor` and an unset fill with: CSS's
 * initial `color`, black. The contrast check measures such a face by it.
 */
export const SVG_INITIAL_INK = "#000000";

/** The CSS colour keywords the contrast check reads in an imported SVG, as hex. */
export const SVG_NAMED_COLOURS: Readonly<Record<string, string>> = {
  black: SVG_INITIAL_INK,
  white: "#ffffff",
};
