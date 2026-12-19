import DOMPurify from "dompurify";

/** The most elements an imported SVG may hold. */
export const SVG_ELEMENTS_MAX = 2000;
/** The deepest an imported SVG may nest. */
export const SVG_DEPTH_MAX = 32;

/** An SVG after the sanitiser: what it kept, what it took out, and why it refused it. */
export type SanitizedSvg =
  | { readonly ok: true; readonly svg: string; readonly removed: readonly string[] }
  | { readonly ok: false; readonly problems: readonly string[] };

const SVG_NS = "http://www.w3.org/2000/svg";

const ELEMENTS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "defs",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "mask",
  "title",
  "desc",
  "animate",
  "animatetransform",
]);

const ATTRIBUTES = new Set([
  "id",
  "viewbox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "fx",
  "fy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "pathlength",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-dashoffset",
  "opacity",
  "transform",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "spreadmethod",
  "clip-path",
  "clip-rule",
  "clippathunits",
  "mask",
  "maskunits",
  "preserveaspectratio",
  "href",
  "xlink:href",
  "attributename",
  "attributetype",
  "type",
  "values",
  "from",
  "to",
  "by",
  "dur",
  "begin",
  "end",
  "repeatcount",
  "repeatdur",
  "keytimes",
  "keysplines",
  "calcmode",
  "additive",
  "accumulate",
  "restart",
]);

const ANIMATABLE = new Set([
  "opacity",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dashoffset",
  "transform",
  "r",
  "rx",
  "ry",
  "cx",
  "cy",
  "x",
  "y",
  "width",
  "height",
  "d",
  "offset",
  "stop-color",
]);

const isScriptUrl = (value: string) => /(?:java|vb)script\s*:/iu.test(value.replace(/\s+/gu, ""));
const reachesOut = (value: string) =>
  [...value.matchAll(/url\(\s*['"]?([^'")]*)/giu)].some(
    (match) => !(match[1] ?? "").trim().startsWith("#"),
  ) || /@import|expression\s*\(/iu.test(value);

const isWrapper = (node: Node) =>
  node instanceof Element &&
  (["html", "head", "body"].includes(node.localName) ||
    (node.localName === "svg" && node.parentElement?.namespaceURI !== SVG_NS));

/**
 * `source` as an SVG safe to draw, or why it is refused. An allowlist of shapes, paint and SMIL
 * runs over the parsed file. Script anywhere (a `<script>`, an `on*` handler, a `javascript:`
 * URL, SMIL aimed at a link or handler) and anything that would fetch (a link or `url()` that
 * isn't to `#` inside the file) refuse the whole file rather than being quietly dropped. What only
 * can't be drawn (`<style>`, `<text>`, `<foreignObject>`, metadata, other attributes) is removed and
 * named. The root needs a `viewBox`, and the file is bounded in elements and depth. DOMPurify's
 * SVG profile then reads the result, and anything more it would remove refuses the file.
 */
export function sanitizeSvg(source: string): SanitizedSvg {
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/iu.test(source))
    return { ok: false, problems: ["It declares a DOCTYPE, entities or a stylesheet."] };
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.localName !== "svg" || parsed.getElementsByTagName("parsererror").length > 0)
    return { ok: false, problems: ["It isn't a well-formed SVG file."] };

  const problems = new Set<string>();
  const removed = new Set<string>();
  let count = 0;
  let deepest = 0;

  const clean = (element: Element, depth: number) => {
    count += 1;
    deepest = Math.max(deepest, depth);
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value;
      if (name.startsWith("on")) problems.add(`It carries an event handler (${attribute.name}).`);
      if (isScriptUrl(value)) problems.add("It carries a javascript: URL.");
      if (name === "href" || name === "xlink:href") {
        if (!value.trim().startsWith("#")) problems.add("It links outside itself.");
        continue;
      }
      if (reachesOut(value)) problems.add("It reaches outside itself (url() or @import).");
      if (name === "attributename" && !ANIMATABLE.has(value.toLowerCase()))
        problems.add(`It animates ${value}, which skins may not.`);
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      if (!ATTRIBUTES.has(name)) {
        removed.add(`${attribute.name}=`);
        element.removeAttribute(attribute.name);
      }
    }
    for (const child of Array.from(element.children)) {
      const tag = child.localName.toLowerCase();
      if (tag === "script") problems.add("It carries a script.");
      if (child.namespaceURI !== SVG_NS || !ELEMENTS.has(tag)) {
        const href = child.getAttribute("href") ?? child.getAttribute("xlink:href");
        if (href !== null && !href.trim().startsWith("#")) problems.add("It links outside itself.");
        if (isScriptUrl(child.outerHTML)) problems.add("It carries a javascript: URL.");
        removed.add(`<${child.localName}>`);
        child.remove();
        continue;
      }
      clean(child, depth + 1);
    }
  };
  clean(root, 1);
  if (problems.size > 0) return { ok: false, problems: [...problems] };
  if (!root.hasAttribute("viewBox")) return { ok: false, problems: ["It has no viewBox."] };
  if (count > SVG_ELEMENTS_MAX)
    return {
      ok: false,
      problems: [`It has ${count} elements; at most ${SVG_ELEMENTS_MAX} are allowed.`],
    };
  if (deepest > SVG_DEPTH_MAX)
    return { ok: false, problems: [`It nests deeper than ${SVG_DEPTH_MAX} levels.`] };
  const svg = new XMLSerializer().serializeToString(root);

  const purify = DOMPurify(window);
  purify.sanitize(svg, {
    USE_PROFILES: { svg: true },
    ADD_TAGS: ["animate", "animateTransform"],
    ADD_ATTR: ["attributeName", "values", "dur", "repeatCount", "keyTimes", "begin", "from", "to"],
  });
  const more = purify.removed.filter((item) => !("element" in item && isWrapper(item.element)));
  if (more.length > 0) return { ok: false, problems: ["DOMPurify's SVG profile would change it."] };
  return { ok: true, svg, removed: [...removed] };
}
