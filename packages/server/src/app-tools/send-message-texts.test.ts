import type { ThreadId, ThreadWords, UserInput } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { joinedWords } from "./send-message-texts.ts";

const [lead, old, asker] = ["lead", "old", "asker"] as unknown as readonly ThreadId[];
const origin = { threadId: lead!, title: "Lead", depth: 1 };
const held = (...writers: string[]): ThreadWords => ({
  people: writers,
  writers,
  unknown: false,
  untold: false,
});
const sent = (more: Partial<UserInput>): UserInput => ({ text: "Do it.", origin, ...more });
const own = (...writers: string[]) => ({ of: lead!, held: held(...writers) });

describe("whose words two joined messages hold", () => {
  it("are the agent's own with the later record, where both are", () => {
    const joined = joinedWords(sent({ ownWords: [own("ada")] }), sent({ ownWords: [own("bo")] }));
    expect(joined).toEqual({ ownWords: [own("bo")] });
  });

  it("aren't its own where either isn't, as one that a release from before this queued", () => {
    expect(joinedWords(sent({}), sent({ ownWords: [own("ada")] }))).toEqual({});
    expect(joinedWords(sent({ ownWords: [own("ada")] }), sent({}))).toEqual({});
  });

  it("keep everyone's whose words were copied into either, once", () => {
    const first = sent({
      ownWords: [own("ada"), { of: old! }],
      wordsBy: ["bo"],
      wordsFrom: [asker!],
    });
    const second = sent({ ownWords: [own("ada")], wordsBy: ["bo", null] });
    const all = {
      ownWords: [own("ada"), { of: old! }],
      wordsBy: ["bo", null],
      wordsFrom: [asker!],
    };
    expect(joinedWords(first, second)).toEqual(all);
    expect(joinedWords(second, first)).toEqual({ ...all, wordsBy: ["bo", null] });
  });
});
