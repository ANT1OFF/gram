import type { ThreadId } from "@gram/contracts";

import type { Api } from "@/api/types";

import { isImagePath, resolveInCheckout } from "./relative-path";

const PAGE_FILES_MAX = 200;

const TEXT_MAX_BYTES = 2 * 1024 * 1024;

/** The `type` of the message a page's frame posts when the person follows a link in it. */
export const PAGE_LINK_MESSAGE = "gram-page-link";

const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
  "style-src 'unsafe-inline' data:",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const FONT = /\.(?:woff2?|ttf|otf)$/i;

const START_PAGE = String.raw`(message) => {
  const storage = () => {
    const kept = new Map();
    return {
      getItem: (key) => kept.get(String(key)) ?? null,
      setItem: (key, value) => void kept.set(String(key), String(value)),
      removeItem: (key) => void kept.delete(String(key)),
      clear: () => kept.clear(),
      key: (index) => [...kept.keys()][index] ?? null,
      get length() { return kept.size; },
    };
  };
  const define = (name, value) =>
    Object.defineProperty(window, name, { value, configurable: true });
  define("localStorage", storage());
  define("sessionStorage", storage());
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"])
    define(name, undefined);
  for (const name of ["pushState", "replaceState"]) {
    const change = history[name].bind(history);
    history[name] = (...args) => { try { change(...args); } catch {} };
  }
  window.addEventListener("load", () => {
    if (location.hash !== "") location.replace(location.href);
  });
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const href = event.target.closest("a[href]")?.getAttribute("href")?.trim();
    if (href === undefined || /^(?:#|javascript:)/i.test(href)) return;
    event.preventDefault();
    parent.postMessage({ type: message, href }, "*");
  });
}`;

const START_SCRIPT = `(${START_PAGE})(${JSON.stringify(PAGE_LINK_MESSAGE)})`;

const base64 = (text: string): string => {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const CSS_REFERENCE =
  /@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?([^;]*);|url\(\s*(["']?)([^"')]+)\4\s*\)/g;

type Files = Pick<Api, "fsFile" | "fsImage">;

/**
 * The HTML file at `path` as one document that needs nothing else, for a frame with no origin: the
 * styles, scripts, images and fonts it names in its own folder are read as `threadId`'s files are,
 * and put into it. What can't be read is left out. Its policy lets its own scripts and styles run
 * and nothing load, fetch or post; the script put first gives it storage that lasts as long as it
 * does, scrolls to the address's fragment and posts the links it can't follow (`PAGE_LINK_MESSAGE`).
 */
export async function pageDocument(api: Files, threadId: ThreadId, path: string): Promise<string> {
  const file = await api.fsFile(path, { threadId, maxBytes: TEXT_MAX_BYTES });
  if (file.content === undefined)
    throw new Error(file.tooLarge ? "It's too large to preview." : "It isn't text.");
  const page = file.path;
  const folder = page.slice(0, page.lastIndexOf("/"));

  const reads = new Map<string, Promise<string | undefined>>();
  const read = (target: string, load: () => Promise<string | undefined>) => {
    const known = reads.get(target);
    if (known !== undefined) return known;
    if (reads.size >= PAGE_FILES_MAX) return Promise.resolve(undefined);
    const reading = load().catch(() => undefined);
    reads.set(target, reading);
    return reading;
  };
  const text = (target: string) =>
    read(target, async () => {
      const found = await api.fsFile(target, { threadId, maxBytes: TEXT_MAX_BYTES });
      return found.content;
    });
  const bytes = (target: string) =>
    read(target, async () => {
      const found = await api.fsImage(target, { threadId });
      return found.base64 === undefined
        ? undefined
        : `data:${found.mediaType};base64,${found.base64}`;
    });
  const asData = async (href: string, from: string) => {
    const target = resolveInCheckout(href, from, folder);
    return target !== undefined && (isImagePath(target) || FONT.test(target))
      ? bytes(target)
      : undefined;
  };

  const styles = async (css: string, from: string, within: readonly string[]): Promise<string> => {
    const parts: Array<Promise<string>> = [];
    let end = 0;
    for (const found of css.matchAll(CSS_REFERENCE)) {
      const [whole, , imported, condition = "", , named] = found;
      parts.push(Promise.resolve(css.slice(end, found.index)));
      end = found.index + whole.length;
      parts.push(
        imported === undefined
          ? asData(named!, from).then((data) => (data === undefined ? whole : `url("${data}")`))
          : sheet(imported, from, within).then((inner) =>
              inner === undefined
                ? ""
                : `@import url("data:text/css;base64,${base64(inner)}")${condition};`,
            ),
      );
    }
    parts.push(Promise.resolve(css.slice(end)));
    return (await Promise.all(parts)).join("");
  };
  const sheet = async (href: string, from: string, within: readonly string[]) => {
    const target = resolveInCheckout(href, from, folder);
    if (target === undefined || within.includes(target)) return undefined;
    const css = await text(target);
    return css === undefined ? undefined : styles(css, target, [...within, target]);
  };

  const doc = new DOMParser().parseFromString(file.content, "text/html");
  const work: Array<Promise<void>> = [];
  const each = <E extends Element>(selector: string, change: (element: E) => Promise<void>) => {
    for (const element of doc.querySelectorAll<E>(selector)) work.push(change(element));
  };
  for (const element of doc.querySelectorAll("style")) {
    work.push(
      styles(element.textContent, page, []).then((css) => {
        element.textContent = css;
      }),
    );
  }
  each<HTMLElement>("[style*='url(']", async (element) => {
    element.setAttribute("style", await styles(element.getAttribute("style")!, page, []));
  });
  each<HTMLLinkElement>("link", async (link) => {
    const css =
      link.relList.contains("stylesheet") && !link.relList.contains("alternate")
        ? await sheet(link.getAttribute("href") ?? "", page, [])
        : undefined;
    if (css === undefined) {
      link.remove();
      return;
    }
    const style = doc.createElement("style");
    style.textContent = css.replaceAll(/<\/style/gi, "<\\/style");
    if (link.media !== "") style.media = link.media;
    if (link.id !== "") style.id = link.id;
    link.replaceWith(style);
  });
  each<HTMLScriptElement>("script[src]", async (script) => {
    const target = resolveInCheckout(script.getAttribute("src")!, page, folder);
    const code = target === undefined ? undefined : await text(target);
    if (code === undefined) return;
    script.removeAttribute("integrity");
    script.src = `data:text/javascript;charset=utf-8;base64,${base64(code)}`;
  });
  each("img[src], input[src], source[src], image, use", async (element) => {
    for (const name of ["src", "href", "xlink:href"]) {
      const href = element.getAttribute(name);
      const data = href === null ? undefined : await asData(href, page);
      if (data !== undefined) element.setAttribute(name, data);
    }
  });
  each("[srcset]", async (element) => {
    const choices = element
      .getAttribute("srcset")!
      .split(/,\s+/)
      .map(async (choice) => {
        const [href = "", ...size] = choice.trim().split(/\s+/);
        return [(await asData(href, page)) ?? href, ...size].join(" ");
      });
    element.setAttribute("srcset", (await Promise.all(choices)).join(", "));
  });
  await Promise.all(work);

  const first = doc.createElement("script");
  first.textContent = START_SCRIPT;
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = PAGE_POLICY;
  doc.head.prepend(policy, first);
  return `${doc.compatMode === "BackCompat" ? "" : "<!doctype html>"}${doc.documentElement.outerHTML}`;
}

/** The file a link in the page at `path` names, beside it or below. */
export const linkedFile = (href: string, path: string): string | undefined => {
  const file = resolveInCheckout(href, path, path.slice(0, path.lastIndexOf("/")));
  const hash = href.indexOf("#");
  return file === undefined ? undefined : `${file}${hash === -1 ? "" : href.slice(hash)}`;
};
