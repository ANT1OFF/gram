import * as Schema from "effect/Schema";
import * as Predicate from "effect/Predicate";

/** The record the mock kit's `new-mock.mjs` keeps beside a mock's version pages. */
export const MOCK_RECORD = "mock.json";
/** The folder beside it that a mock's screenshots go in. */
export const MOCK_SHOTS = "shots";
/** No more directions than this on one card: a mock is two to four, with their states. */
export const MOCK_DIRECTIONS_MAX = 8;
/** The longest path an option or a question may name. */
export const MOCK_PATH_MAX = 1_024;

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const PAGE = /\.html?$/i;
const BOARD = /^[A-Za-z0-9][\w .·@-]{0,79}$/;

/** `path`'s last segment, the only part of it a card shows. */
export const pathName = (path: string): string => {
  const value = path.trim();
  let end = value.length;
  while (end > 0 && (value[end - 1] === "/" || value[end - 1] === "\\")) end--;
  const trimmed = value.slice(0, end);
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
};

/** Whether `path` names a screenshot a card can show: PNG, JPEG, WebP or GIF. */
export const isMockImagePath = (path: string): boolean => IMAGE.test(path.trim());

/** Whether `path` names a mock page, an HTML file. */
export const isMockPagePath = (path: string): boolean => PAGE.test(path.trim());

/**
 * A preview target taken apart: `…/v1.html#c-hybrid-popover` is the page and the board the mock kit
 * focuses for that fragment (a board's id, or its name, which the kit slugs the same way).
 */
export const splitPreviewTarget = (
  target: string,
): { readonly path: string; readonly board: string | undefined } => {
  const trimmed = target.trim();
  const hash = trimmed.indexOf("#");
  if (hash === -1) return { path: trimmed, board: undefined };
  const board = trimmed.slice(hash + 1).trim();
  return { path: trimmed.slice(0, hash).trim(), board: board === "" ? undefined : board };
};

/** The page and board as one preview target again. */
export const joinPreviewTarget = (path: string, board: string | undefined): string =>
  board === undefined || board === "" ? path : `${path}#${board}`;

/** The id the mock kit gives a board named `name` (`kit.js` `slug`), which its URL fragment names. */
export const boardSlug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** What a question's `mock` names: the kit's record, or a page. */
export type MockRefKind = "record" | "page";

export const mockRefKind = (path: string): MockRefKind | undefined =>
  pathName(path).toLowerCase() === MOCK_RECORD
    ? "record"
    : isMockPagePath(splitPreviewTarget(path).path)
      ? "page"
      : undefined;

/** The most references one question carries. */
export const QUESTION_REFS_MAX = 6;

const URL_REF = /^https?:\/\//i;
// oxlint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * What a question's reference is, which decides how its Open button opens it: a web `url`, a mock
 * or other HTML `page` (with an optional `#board`), an `image`, or any other `file`.
 */
export type RefKind = "url" | "page" | "image" | "file";

export const refKind = (ref: string): RefKind => {
  const value = ref.trim();
  if (URL_REF.test(value)) return "url";
  if (isMockPagePath(splitPreviewTarget(value).path)) return "page";
  return isMockImagePath(value) ? "image" : "file";
};

/** What a reference's Open button says: a page's or file's name, a link's host and path. */
export const refName = (ref: string): string => {
  const value = ref.trim();
  if (refKind(value) !== "url") return pathName(splitPreviewTarget(value).path) || value;
  try {
    const url = new URL(value);
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.host}${path}`;
  } catch {
    return value;
  }
};

/** A question's `refs` as kept: each as given, trimmed, the empty ones left out. */
export const givenRefs = (refs: ReadonlyArray<string>): string[] =>
  refs.map((ref) => ref.trim()).filter((ref) => ref !== "");

/** Why a question's `refs` are refused, by their shape; `undefined` when they are fine. */
export const refsProblem = (refs: ReadonlyArray<string> | undefined): string | undefined => {
  if (refs === undefined) return undefined;
  if (refs.length > QUESTION_REFS_MAX) {
    return `Give at most ${QUESTION_REFS_MAX} \`refs\`: the ones the decision turns on.`;
  }
  for (const raw of refs) {
    const ref = raw.trim();
    if (ref === "") return "A ref can't be empty: give a path in your folders or an https link.";
    if (CONTROL.test(ref)) {
      return `${pathName(ref)} has a line break or another control character in it, which a ref can't hold.`;
    }
    if (ref.length > MOCK_PATH_MAX) return `Keep each ref shorter: ${pathName(ref)} isn't.`;
    if (refKind(ref) === "url") {
      if (!URL.canParse(ref)) return `${ref} isn't a link Gram can open.`;
      continue;
    }
    const { path, board } = splitPreviewTarget(ref);
    if (board !== undefined && isMockPagePath(path) && !BOARD.test(board)) {
      return `${pathName(path)}'s board after the # has to be a board's id or name, such as c-hybrid-popover.`;
    }
  }
  return undefined;
};

/** An option's pictures as `ask_user` and `ask_question` take them. */
export interface ChoiceVisuals {
  readonly label: string;
  readonly image?: string | undefined;
  readonly preview?: string | undefined;
}

/**
 * Why the visuals of a question are refused, by their shape alone, in words the agent can act on;
 * `undefined` when they are fine. Where they are is the server's to check, against the asking
 * thread's folders.
 */
export const visualsProblem = (
  options: ReadonlyArray<ChoiceVisuals>,
  mock: string | undefined,
): string | undefined => {
  for (const option of options) {
    const name = option.label.trim();
    if (option.image !== undefined) {
      const image = option.image.trim();
      if (image.length > MOCK_PATH_MAX) return `Keep ${name}'s image path shorter.`;
      if (image !== "" && !isMockImagePath(image)) {
        return `${name}'s image has to be a PNG, JPEG, WebP or GIF screenshot: ${pathName(image)} isn't one.`;
      }
    }
    if (option.preview !== undefined) {
      const preview = option.preview.trim();
      if (preview.length > MOCK_PATH_MAX) return `Keep ${name}'s preview path shorter.`;
      if (preview === "") continue;
      const { path, board } = splitPreviewTarget(preview);
      if (!isMockPagePath(path)) {
        return `${name}'s preview has to be a mock page, an HTML file, with an optional #board: ${pathName(path)} isn't one.`;
      }
      if (board !== undefined && !BOARD.test(board)) {
        return `${name}'s board after the # has to be a board's id or name, such as c-hybrid-popover.`;
      }
    }
  }
  if (mock !== undefined && mock.trim() !== "") {
    if (mock.trim().length > MOCK_PATH_MAX) return "Keep the mock's path shorter.";
    if (mockRefKind(mock) === undefined) {
      return `\`mock\` has to be a mock's ${MOCK_RECORD} or one of its HTML pages: ${pathName(mock)} is neither.`;
    }
  }
  return undefined;
};

const VISUAL_LINE = /^(image|preview):\s?(.*)$/i;
const MOCK_LINE = /^mock:\s?(.*)$/i;
const REF_LINE = /^ref:\s?(.*)$/i;

/** An option's `Image:` or `Preview:` line in questions.md, when it names one of its kind. */
export const visualLineOf = (
  line: string,
): { kind: "image" | "preview"; path: string } | undefined => {
  const said = VISUAL_LINE.exec(line);
  if (said === null) return undefined;
  const kind = said[1]!.toLowerCase() === "image" ? "image" : "preview";
  const path = said[2]!.trim();
  const fits =
    kind === "image" ? isMockImagePath(path) : isMockPagePath(splitPreviewTarget(path).path);
  return path !== "" && fits ? { kind, path } : undefined;
};

/** A question's `Mock:` line in questions.md, when it names a mock's record or page. */
export const mockLineOf = (line: string): string | undefined => {
  const path = MOCK_LINE.exec(line)?.[1]?.trim();
  return path !== undefined && path !== "" && mockRefKind(path) !== undefined ? path : undefined;
};

const PLACED = /^(?:\/|[A-Za-z]:[\\/]|https?:\/\/)/i;

/**
 * A question's `Ref:` line in questions.md: an absolute path, as every placed one is, or a link;
 * a line of context that only starts the same way stays context.
 */
export const refLineOf = (line: string): string | undefined => {
  const ref = REF_LINE.exec(line)?.[1]?.trim();
  return ref !== undefined && PLACED.test(ref) ? ref : undefined;
};

/** A direction's screenshots, by the theme they were taken in. */
export const MockShots = Schema.Struct({
  dark: Schema.optionalKey(Schema.String),
  light: Schema.optionalKey(Schema.String),
});
export type MockShots = typeof MockShots.Type;

export const MockDirection = Schema.Struct({
  name: Schema.String,
  /** The board Open in Preview focuses, by the id the kit gives it. */
  board: Schema.optionalKey(Schema.String),
  shots: MockShots,
});
export type MockDirection = typeof MockDirection.Type;

/** What `show_mock` puts in a reply: the `mock` data part. Paths are absolute and confined. */
export const MockCardData = Schema.Struct({
  title: Schema.String,
  slug: Schema.optionalKey(Schema.String),
  /** `draft`, `in-review` or `approved`, as `mock.json` says. */
  status: Schema.optionalKey(Schema.String),
  /** The version the card shows, and the approved one when there is one. */
  version: Schema.optionalKey(Schema.Number),
  approved: Schema.optionalKey(Schema.Number),
  /** The version page Open in Preview opens. */
  page: Schema.String,
  /** The mock's `mock.json`, when it has one. */
  record: Schema.optionalKey(Schema.String),
  directions: Schema.Array(MockDirection),
});
export type MockCardData = typeof MockCardData.Type;

/** `mock.json` as read: whatever of it is well formed. */
export interface MockRecord {
  readonly title: string | undefined;
  readonly slug: string | undefined;
  readonly status: string | undefined;
  readonly current: number | undefined;
  readonly approved: number | undefined;
  readonly versions: ReadonlyArray<{ readonly n: number; readonly file: string }>;
  /** Named directions with their shots, relative to the mock's folder; absent to read `shots/`. */
  readonly directions:
    | ReadonlyArray<{
        readonly name: string;
        readonly board: string | undefined;
        readonly shots: { readonly dark?: string; readonly light?: string };
      }>
    | undefined;
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

const shotIn = (shots: object, theme: "dark" | "light"): unknown =>
  theme === "dark"
    ? "dark" in shots
      ? shots.dark
      : undefined
    : "light" in shots
      ? shots.light
      : undefined;

/** `mock.json`'s fields, forgiving of what an agent or a person left out; `undefined` if not JSON. */
export const parseMockRecord = (content: string): MockRecord | undefined => {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!Predicate.isObject(raw)) return undefined;
  const record = raw;
  const versions = (Array.isArray(record["versions"]) ? record["versions"] : []).flatMap(
    (version: unknown) => {
      if (typeof version !== "object" || version === null) return [];
      const n = count("n" in version ? version.n : undefined);
      const file = text("file" in version ? version.file : undefined);
      return n === undefined || file === undefined || !isMockPagePath(file) ? [] : [{ n, file }];
    },
  );
  const directions = Array.isArray(record["directions"])
    ? record["directions"].flatMap((direction: unknown) => {
        if (typeof direction !== "object" || direction === null) return [];
        const name = text("name" in direction ? direction.name : undefined);
        if (name === undefined) return [];
        const shots: unknown = "shots" in direction ? direction.shots : undefined;
        const shot = (theme: "dark" | "light") => {
          const path =
            typeof shots === "object" && shots !== null ? text(shotIn(shots, theme)) : undefined;
          return path !== undefined && isMockImagePath(path) ? { [theme]: path } : {};
        };
        return [
          {
            name,
            board: text("board" in direction ? direction.board : undefined),
            shots: { ...shot("dark"), ...shot("light") },
          },
        ];
      })
    : undefined;
  return {
    title: text(record["title"]),
    slug: text(record["slug"]),
    status: text(record["status"]),
    current: count(record["current"]),
    approved: count(record["approved"]),
    versions,
    directions,
  };
};

const THEMED = /^(.*?)[-_.](dark|light)$/i;

const directionName = (stem: string): string => {
  const words = stem.replace(/[-_]+/g, " ").trim();
  return words === "" ? stem : `${words[0]!.toUpperCase()}${words.slice(1)}`;
};

/**
 * Directions read from the file names in `shots/`, for a `mock.json` that names none: one per
 * name, with `-dark` and `-light` ones paired (`c-popover-dark.png`, `c-popover-light.png`), in
 * name order, at most `MOCK_DIRECTIONS_MAX`. A shot with no theme in its name is the light one.
 */
export const directionsFromShots = (
  names: ReadonlyArray<string>,
): Array<{ readonly name: string; readonly shots: { dark?: string; light?: string } }> => {
  const byStem = new Map<string, { dark?: string; light?: string }>();
  for (const name of names.toSorted()) {
    if (!isMockImagePath(name) || name.startsWith(".")) continue;
    const stem = name.slice(0, name.lastIndexOf("."));
    const themed = THEMED.exec(stem);
    const key = themed?.[1] ?? stem;
    const theme = themed?.[2]?.toLowerCase() === "dark" ? "dark" : "light";
    const shots = byStem.get(key) ?? {};
    shots[theme] ??= name;
    byStem.set(key, shots);
  }
  return [...byStem]
    .slice(0, MOCK_DIRECTIONS_MAX)
    .map(([stem, shots]) => ({ name: directionName(stem), shots }));
};

/** The shot a card shows for `theme`, or the other one when that is all there is. */
export const shotFor = (shots: MockShots, theme: "dark" | "light"): string | undefined =>
  shots[theme] ?? (theme === "dark" ? shots.light : shots.dark);
