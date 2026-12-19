import { describe, expect, it, vi } from "vitest";

import { commandEffect, requestTalk, spokenReply, takeTalk } from "./companion-voice";

describe("spoken replies", () => {
  it("reads the first sentence or two, without markdown or code", () => {
    expect(
      spokenReply(
        "**Tests pass.** I opened [the draft PR](https://example.test/pr/1). Next I'll run `bun run lint`. Then more.",
      ),
    ).toBe("Tests pass. I opened the draft PR.");
  });

  it("skips code blocks and list marks", () => {
    expect(spokenReply("- Done\n```ts\nconst a = 1;\n```\n- Pushed")).toBe("Done Pushed");
  });

  it("cuts a long sentence at a word, within the limit", () => {
    const said = spokenReply(`${"word ".repeat(80)}end.`, 50);
    expect(said?.length).toBeLessThanOrEqual(51);
    expect(said?.endsWith("…")).toBe(true);
  });

  it("says nothing for a reply that is only code", () => {
    expect(spokenReply("```\nls\n```")).toBeUndefined();
  });
});

describe("keys from outside Gram", () => {
  it("summon opens the chat, or puts it back when it has the focus", () => {
    expect(commandEffect("summon", false)).toEqual({ open: true });
    expect(commandEffect("summon", true)).toEqual({ open: false });
  });

  it("talk keys open the chat and listen", () => {
    expect(commandEffect("talk-start", true)).toEqual({
      open: true,
      talk: "start",
    });
    expect(commandEffect("talk-stop", false)).toEqual({
      open: true,
      talk: "stop",
    });
    expect(commandEffect("talk", false)).toEqual({
      open: true,
      talk: "toggle",
    });
  });

  it("keeps a press for the input that mounts, and a release before then drops it", () => {
    requestTalk("start");
    const first = vi.fn();
    const stopFirst = takeTalk(first);
    expect(first).toHaveBeenCalledWith("start");
    stopFirst();

    requestTalk("start");
    requestTalk("stop");
    const second = vi.fn();
    const stopSecond = takeTalk(second);
    expect(second).not.toHaveBeenCalled();
    requestTalk("stop");
    expect(second).toHaveBeenCalledWith("stop");
    stopSecond();
  });
});
