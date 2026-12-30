import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCn } from "cn/config";
import { describe, expect, it } from "vitest";

import { cnConfig } from "./cn-config";
import { cnTablesSource } from "./cn-tables-source";
import { cn } from "./utils";

const src = join(import.meta.dirname, "..");

describe("cn", () => {
  it("keeps a type step beside a text colour", () => {
    expect(cn("text-meta", "text-muted-foreground")).toBe("text-meta text-muted-foreground");
    expect(cn("text-body-strong text-fg", "text-(--section-count)")).toBe(
      "text-body-strong text-(--section-count)",
    );
  });

  it("lets a later token replace an earlier one in its group", () => {
    expect(cn("text-xs", "text-meta")).toBe("text-meta");
    expect(cn("text-body", "text-reading")).toBe("text-reading");
    expect(cn("rounded-md", "rounded-2xs")).toBe("rounded-2xs");
    expect(cn("shadow-raised", "shadow-overlay")).toBe("shadow-overlay");
    expect(cn("p-2", "p-section")).toBe("p-section");
    expect(cn("gap-inset", "gap-1")).toBe("gap-1");
  });

  it("has tables compiled from the current tokens (bun run --cwd apps/web cn:tables)", () => {
    expect(readFileSync(join(src, "lib", "cn-tables.gen.ts"), "utf8")).toBe(cnTablesSource());
  });

  it("merges the app's classes as compiling the tokens in the browser would", () => {
    const atRuntime = createCn(cnConfig);
    const classes = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) => [
        ...readFileSync(join(src, file), "utf8").matchAll(/"([^"\n]*-[^"\n]*)"/g),
      ])
      .map((match) => match[1] ?? "");
    const differing = classes.filter((each, index) => {
      // Beside a neighbour and all of its own tokens backwards, so that groups collide.
      const other = `${classes[index + 1] ?? ""} ${each.split(" ").toReversed().join(" ")}`;
      return cn(each, other) !== atRuntime(each, other);
    });
    expect(classes.length).toBeGreaterThan(1000);
    expect(differing).toEqual([]);
  });
});
