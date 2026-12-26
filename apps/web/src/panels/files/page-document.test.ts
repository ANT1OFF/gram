// @vitest-environment happy-dom
import type { FileImage, FsFile, ThreadId } from "@gram/contracts";
import { describe, expect, it, vi } from "vitest";

import { linkedFile, pageDocument } from "./page-document";

const T = "t-1" as ThreadId;
const FOLDER = "/data/shared/ws/mock";

const files = (texts: Record<string, string>, binaries: Record<string, string> = {}) => ({
  fsFile: vi.fn(async (path: string): Promise<FsFile> => {
    const content = texts[path];
    if (content === undefined) throw new Error("no such file");
    return { path, size: content.length, binary: false, tooLarge: false, content };
  }),
  fsImage: vi.fn(async (path: string): Promise<FileImage> => {
    const mediaType = binaries[path];
    if (mediaType === undefined) throw new Error("no such file");
    return { path, mediaType, size: 3, tooLarge: false, base64: "cG5n" };
  }),
});

const decoded = (url: string) => atob(url.slice(url.indexOf(",") + 1));

describe("pageDocument", () => {
  it("puts the styles, scripts, images and fonts beside the page into it", async () => {
    const api = files(
      {
        [`${FOLDER}/v1.html`]: `<!doctype html><html><head><title>M</title>
          <link rel="stylesheet" href="kit/kit.css"><script src="kit/kit.js" defer></script>
          <style>@font-face { font-family: I; src: url("kit/inter.woff2") }</style></head>
          <body><img src="shots/a.png"></body></html>`,
        [`${FOLDER}/kit/kit.css`]: `.a { background: url(../shots/a.png) }`,
        [`${FOLDER}/kit/kit.js`]: `window.kit = "é"`,
      },
      { [`${FOLDER}/kit/inter.woff2`]: "font/woff2", [`${FOLDER}/shots/a.png`]: "image/png" },
    );
    const html = await pageDocument(api, T, `${FOLDER}/v1.html`);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector("link")).toBeNull();
    expect(html).toContain('.a { background: url("data:image/png;base64,cG5n") }');
    expect(html).toContain('src: url("data:font/woff2;base64,cG5n")');
    expect(doc.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,cG5n");
    const script = doc.querySelector("script[src]")!;
    expect(script.hasAttribute("defer")).toBe(true);
    expect(decoded(script.getAttribute("src")!)).toBe('window.kit = "Ã©"');
    expect(api.fsImage).toHaveBeenCalledTimes(2);
    for (const [, options] of api.fsFile.mock.calls as unknown as Array<[string, object]>)
      expect(options).toMatchObject({ threadId: T });
  });

  it("reads nothing outside the page's folder, and leaves out what it can't read", async () => {
    const api = files({
      [`${FOLDER}/v1.html`]: `<link rel="stylesheet" href="../other/a.css">
        <link rel="stylesheet" href="https://example.com/b.css"><link rel="preconnect" href="https://example.com">
        <img src="../secret.png"><img src="gone.png"><p>Still here</p>`,
    });
    const html = await pageDocument(api, T, `${FOLDER}/v1.html`);
    expect(api.fsFile.mock.calls.map(([path]) => path)).toEqual([`${FOLDER}/v1.html`]);
    expect(api.fsImage.mock.calls.map(([path]) => path)).toEqual([`${FOLDER}/gone.png`]);
    expect(html).not.toContain("<link");
    expect(html).toContain("Still here");
  });

  it("stops at styles that import each other", async () => {
    const api = files({
      [`${FOLDER}/v1.html`]: `<link rel="stylesheet" href="a.css">`,
      [`${FOLDER}/a.css`]: `@import "b.css"; .a { color: red }`,
      [`${FOLDER}/b.css`]: `@import url("a.css"); .b { color: blue }`,
    });
    const html = await pageDocument(api, T, `${FOLDER}/v1.html`);
    const imported = /@import url\("([^"]+)"\)/.exec(html)![1]!;
    expect(decoded(imported)).toContain(".b { color: blue }");
    expect(decoded(imported)).not.toContain("@import");
  });

  it("puts the policy and the start before the page's own", async () => {
    const api = files({ [`${FOLDER}/v1.html`]: `<head><script>own()</script></head>` });
    const html = await pageDocument(api, T, `${FOLDER}/v1.html`);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const [policy, first, own] = doc.head.children;
    expect(policy!.getAttribute("content")).toContain("default-src 'none'");
    expect(first!.textContent).toContain('"gram-page-link"');
    expect(own!.textContent).toBe("own()");
    expect(doc.scripts).toHaveLength(2);
  });

  it("says why a page can't be shown", async () => {
    const api = {
      ...files({}),
      fsFile: async (path: string): Promise<FsFile> => ({
        path,
        size: 9_000_000,
        binary: false,
        tooLarge: true,
      }),
    };
    await expect(pageDocument(api, T, `${FOLDER}/v1.html`)).rejects.toThrow("too large");
  });
});

it("linkedFile names a page beside this one, and nothing outside its folder", () => {
  expect(linkedFile("v2.html#b", `${FOLDER}/v1.html`)).toBe(`${FOLDER}/v2.html#b`);
  expect(linkedFile("../../x.html", `${FOLDER}/v1.html`)).toBeUndefined();
});
