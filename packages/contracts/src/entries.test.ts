import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = dirname(fileURLToPath(import.meta.url));

/**
 * The entries of what only the server and host processes run. The web app imports nothing but
 * types from them (`.oxlintrc.json` holds it to that), and nothing any other entry brings in by
 * value imports what they export, so a contract added behind one never loads in the browser.
 */
const NOT_BROWSER = ["entries/host.ts", "entries/server.ts"];

const source = (file: string) => readFileSync(join(SRC, file), "utf8");
const at = (file: string, from: string) =>
  relative(SRC, join(SRC, dirname(file), from)).replaceAll("\\", "/");

/** Each relative `import … from` and `export … from` in `file`, and whether it is types only. */
const specifiers = (file: string) =>
  [...source(file).matchAll(/^(import|export)\s+(type\s+)?[^;]*?\bfrom\s+"(\.[^"]+)";/gms)].map(
    (m) => ({ typeOnly: m[2] !== undefined, file: at(file, m[3]!) }),
  );

/** Every file `entry` reaches by value, and the file that brought each in. */
function reach(entry: string): Map<string, string> {
  const by = new Map<string, string>([[entry, entry]]);
  const visit = (file: string) => {
    for (const each of specifiers(file)) {
      if (each.typeOnly || by.has(each.file)) continue;
      by.set(each.file, file);
      visit(each.file);
    }
  };
  visit(entry);
  return by;
}

/** The modules a server or host entry names: their own, whoever else they import. */
const owned = new Set(NOT_BROWSER.flatMap((entry) => specifiers(entry).map((each) => each.file)));

const manifest = JSON.parse(readFileSync(join(SRC, "../package.json"), "utf8")) as {
  exports: Record<string, { default: string }>;
};
/** Every package entry but those, by subpath: what the web app may import by value. */
const shared = Object.entries(manifest.exports)
  .map(([path, target]) => [path, relative(SRC, join(SRC, "..", target.default))] as const)
  .filter(([, file]) => !NOT_BROWSER.includes(file) && !owned.has(file));

describe("the package's entries", () => {
  it("names each server and host entry in package.json", () => {
    const targets = Object.values(manifest.exports).map((target) => target.default);
    for (const entry of NOT_BROWSER) expect(targets).toContain(`./src/${entry}`);
  });

  it.each(shared)("%s brings in no server or host module by value", (_path, entry) => {
    const reached = reach(entry);
    const leaks = [...reached.keys()]
      .filter((file) => owned.has(file))
      .map((file) => `${reached.get(file)} imports ${file}`);
    expect(
      leaks,
      "A module the browser can load imports a server-only or host-only one, so it loads in the web app's first paint. Import its types with `import type`, or move the value both need into a module the root entry exports.",
    ).toEqual([]);
  });
});
