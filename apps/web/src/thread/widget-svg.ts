const WIDGET_TOKENS = [
  ["--fg", "--fg"],
  ["--fg-muted", "--fg-muted"],
  ["--bg", "--surface-2"],
  ["--surface", "--surface-3"],
  ["--border", "--border-subtle"],
  ["--accent", "--accent"],
  ["--success", "--success-text"],
  ["--warning", "--warning-text"],
  ["--danger", "--danger-text"],
  ["--info", "--info-text"],
  ["--font", "--font-ui"],
] as const;

type WidgetToken = (typeof WIDGET_TOKENS)[number][0];

export type WidgetTheme = Readonly<Record<WidgetToken, string>>;

/** The page's current values for `WIDGET_TOKENS`; a token the theme leaves unset is dropped. */
export const readWidgetTheme = (root: Element): Partial<WidgetTheme> => {
  const style = getComputedStyle(root);
  const theme: Partial<Record<WidgetToken, string>> = {};
  for (const [name, source] of WIDGET_TOKENS) {
    const value = style.getPropertyValue(source).trim();
    if (value !== "") theme[name] = value;
  }
  return theme;
};

const tagEnd = (text: string, from: number): number => {
  let quote: string | undefined;
  for (let i = from; i < text.length; i++) {
    const char = text[i]!;
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return i + 1;
    }
  }
  return -1;
};

const rootStart = (svg: string): number => {
  let i = 0;
  for (;;) {
    while (i < svg.length && /\s/.test(svg[i]!)) i++;
    const close = svg.startsWith("<?", i)
      ? "?>"
      : svg.startsWith("<!--", i)
        ? "-->"
        : /^<!doctype/i.test(svg.slice(i, i + 9))
          ? ">"
          : undefined;
    const end = close === undefined ? -1 : svg.indexOf(close, i);
    if (close === undefined || end === -1) return i;
    i = end + close.length;
  }
};

/**
 * `svg` with the theme declared on its root, as the first thing inside it so the drawing's own
 * styles still win. A value is dropped if it could close the style element it is written into.
 */
export const themedSvg = (svg: string, theme: Partial<WidgetTheme>): string => {
  const declarations = Object.entries(theme)
    .filter(([, value]) => !/[<>{}]/.test(value))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  if (declarations === "") return svg;
  const start = rootStart(svg);
  if (!/^<svg[\s>/]/i.test(svg.slice(start, start + 5))) return svg;
  const at = tagEnd(svg, start);
  if (at === -1 || svg[at - 2] === "/") return svg;
  return `${svg.slice(0, at)}<style>:root{${declarations}}</style>${svg.slice(at)}`;
};

const TALLEST = 384;
const NARROWEST = 320;

const attribute = (tag: string, name: string): string | undefined => {
  const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return found?.[1] ?? found?.[2];
};

const pixels = (value: string | undefined): number | undefined =>
  value !== undefined && /^\s*\d*\.?\d+(?:px)?\s*$/i.test(value) && Number.parseFloat(value) > 0
    ? Number.parseFloat(value)
    : undefined;

/**
 * The size to show `svg` at in a transcript, in pixels: its own width and height, or its viewBox's.
 * An image of an SVG that says no width has none, and takes no room where its box fits its content.
 */
export const widgetSize = (svg: string): { readonly width: number; readonly height: number } => {
  const start = rootStart(svg);
  const end = tagEnd(svg, start);
  const tag = end === -1 ? "" : svg.slice(start, end);
  const box = (attribute(tag, "viewBox") ?? "").trim().split(/[\s,]+/);
  const [boxWidth, boxHeight] = [pixels(box[2]), pixels(box[3])];
  const [ownWidth, ownHeight] = [pixels(attribute(tag, "width")), pixels(attribute(tag, "height"))];
  const [width, height] =
    ownWidth !== undefined && ownHeight !== undefined
      ? [ownWidth, ownHeight]
      : boxWidth !== undefined && boxHeight !== undefined
        ? [boxWidth, boxHeight]
        : [300, 150];
  const scale = Math.min(Math.max(1, NARROWEST / width), TALLEST / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
};

/** An SVG document as an `<img>` source. */
export const svgDataUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
