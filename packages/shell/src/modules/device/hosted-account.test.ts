// An account answer counts only when its Cache-Control says no-store as a directive of its own.

import { describe, expect, it } from "vitest";
import { saysNoStore } from "./hosted-account.ts";

describe("saysNoStore", () => {
  it("finds no-store among the header's own directives, in any case and spacing", () => {
    for (const header of [
      "no-store",
      "private, no-store",
      " NO-STORE ,max-age=0",
      'x="a,b", no-store',
      "public,\tno-store\t",
    ])
      expect(saysNoStore(header), header).toBe(true);
  });

  it("ignores no-store inside a quoted argument, a longer name, or a header that doesn't close", () => {
    for (const header of [
      null,
      "",
      "no-cache",
      "no-store-ish",
      "no-store=1x",
      'public, max-age=60, x-note="foo, no-store, bar"',
      'x-note="no-store"',
      'x-note="a\\", no-store',
      'x-note="open, no-store',
      // Blanks HTTP doesn't take as blanks make another word.
      "public, \u00a0no-store",
      "no-store\u00a0",
      "no-store\u2003",
      "\u3000no-store",
      "no-store\n",
    ])
      expect(saysNoStore(header), String(header)).toBe(false);
  });
});
