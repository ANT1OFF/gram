import { describe, expect, it } from "vitest";

import { asksToLook, captureFile, lookDecision } from "./companion-awareness";

describe("whether a look asks first", () => {
  it("asks once per thread, never when off, never again once allowed there", () => {
    expect(lookDecision("ask", false)).toBe("ask");
    expect(lookDecision("ask", true)).toBe("go");
    expect(lookDecision("allow", false)).toBe("go");
    expect(lookDecision("off", true)).toBe("off");
  });
});

describe("asking by words", () => {
  it("looks when the whole message asks it to, and not at other uses of the words", () => {
    expect(asksToLook("look at this")).toBe(true);
    expect(asksToLook("Can you look at my screen?")).toBe(true);
    expect(asksToLook("could you please take a look at this, please!")).toBe(true);
    expect(asksToLook("what am I looking at?")).toBe(true);
    expect(asksToLook("can you look at this error: TypeError: x is undefined")).toBe(false);
    expect(asksToLook("so I said look at that and he left")).toBe(false);
    expect(asksToLook("look at the logs in server.ts")).toBe(false);
    expect(asksToLook("I'll look into it")).toBe(false);
  });
});

describe("a capture as a file", () => {
  it("is a PNG named after what it shows, with nothing a path could use", async () => {
    const file = await captureFile({
      ok: true,
      png: new Uint8Array([137, 80, 78, 71]),
      app: "Firefox",
      title: "a/b: PR #1188",
    });
    expect(file.type).toBe("image/png");
    expect(file.name).toBe("Firefox — a b PR #1188.png");
  });
});
