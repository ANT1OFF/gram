import { describe, expect, it } from "vitest";
import { MessageId } from "@gram/contracts";
import {
  LEFT_OUT,
  makePieces,
  PIECE_CHARS,
  piecesOfText,
  sizeOf,
  TURN_BYTES,
} from "./live-pieces.ts";
import type { LiveTurn } from "../runtime/thread-runtimes-shape.ts";

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
const KEY = ["PRIVATE", "KEY-----"].join(" ");
const block = `-----BEGIN ${KEY}\n${"MIIEvQ+/aa\n".repeat(400)}-----END ${KEY}`;

const turnOf = (...parts: ReadonlyArray<object>): Pick<LiveTurn, "messages"> => ({
  messages: [
    {
      id: MessageId.make("a1"),
      metadata: { turnId: "t1" },
      parts: parts as LiveTurn["messages"][number]["parts"],
    },
  ],
});
const bodies = (turn: Pick<LiveTurn, "messages">) =>
  makePieces()(turn).map(({ part, piece, body }) => [part, piece, JSON.parse(body) as unknown]);

const outputOf = (output: string) =>
  JSON.stringify(
    bodies(turnOf({ type: "tool-Bash", state: "output-available", preliminary: true, output })),
  );

describe("a text in pieces", () => {
  it("is whole when put together, and none ends inside a word", () => {
    const text = words(2_000);
    const pieces = piecesOfText(text, false);
    expect(pieces.length).toBeGreaterThan(5);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces.slice(0, -1)) expect(piece).toMatch(/\s$/);
  });

  it("changes only its last piece as it grows", () => {
    const text = words(2_000);
    let before = piecesOfText(text.slice(0, 1), true);
    for (let end = 1; end <= text.length; end += 97) {
      const now = piecesOfText(text.slice(0, end), true);
      expect(now.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
      expect(now.every((piece) => piece.length <= PIECE_CHARS)).toBe(true);
      before = now;
    }
  });

  it("holds back a word it may still be in", () => {
    expect(piecesOfText("the key is sk-ab", true)).toEqual(["the key is "]);
    expect(piecesOfText("the key is sk-ab", false)).toEqual(["the key is sk-ab"]);
  });

  it("never splits a private key, and holds back one that hasn't ended", () => {
    const text = `${words(250)}\n${block}\n${words(400)}`;
    const holding = piecesOfText(text, false).filter((piece) => piece.includes("MIIEvQ"));
    expect(holding).toHaveLength(1);
    expect(holding[0]).toContain(block);
    const half = text.slice(0, text.indexOf("BEGIN") + 700);
    expect(piecesOfText(half, true).join("")).not.toContain("MIIEvQ");
  });

  it("leaves out a word too long to be prose", () => {
    expect(piecesOfText(`a ${"x".repeat(9_000)} b`, false).join("")).toBe(`a ${LEFT_OUT} b`);
  });
});

describe("a turn in pieces", () => {
  it("is the message without its parts, then each part", () => {
    const text = words(500);
    const made = bodies(turnOf({ type: "text", text, state: "done" }, { type: "step-start" }));
    expect(made[0]).toEqual([-1, 0, { id: "a1", role: "assistant", metadata: { turnId: "t1" } }]);
    const [first, ...rest] = made.filter(([part]) => part === 0).map(([, , body]) => body);
    expect((first as { text: string }).text + rest.join("")).toBe(text);
    expect(made.at(-1)).toEqual([1, 0, { type: "step-start" }]);
  });

  it("cuts a large tool call, and holds back the last word a running command wrote", () => {
    const call = { type: "dynamic-tool", toolName: "Bash", state: "output-available" };
    const [, large] = bodies(turnOf({ ...call, output: { text: words(20_000) } }));
    expect(JSON.stringify(large).length).toBeLessThan(40_000);
    expect(JSON.stringify(large)).toContain(LEFT_OUT);
    const [, running] = bodies(turnOf({ ...call, preliminary: true, output: "token AKIA12" }));
    expect(running?.[2]).toMatchObject({ output: "token " });
  });

  it("sees a part that was changed in place", () => {
    const part = { type: "text", text: "one ", state: "streaming" };
    const make = makePieces();
    make(turnOf(part));
    part.text += "two ";
    expect(make(turnOf(part)).at(-1)?.body).toContain("one two ");
  });

  const keyLine = `${"MIIEvQ+/aa".repeat(6)}abcd`;
  it.each([
    ["alone", (line: string) => line],
    ["numbered", (line: string, at: number) => `${at}\t${line}`],
    ["after a name", (line: string) => `key: ${line}`],
  ])("leaves out the rest of a private key that lost its beginning, its lines %s", (_as, put) => {
    const lines = Array.from({ length: 200 }, (_, at) => put(keyLine, at)).join("\n");
    for (const cut of [0, 10, 63]) {
      const tail = `${cut === 0 ? "\n\n" : ""}${lines.slice(cut)}\n`;
      expect(outputOf(tail)).not.toContain("MIIEvQ");
      const ended = outputOf(`${tail}MIIEvQ==\n-----END ${KEY}\nand then \n`);
      expect(ended).not.toContain("MIIEvQ");
      expect(ended).toContain("and then");
    }
  });

  it("leaves out the word that running output was cut in, and nothing of short output", () => {
    const rest = ` ${words(1_500)} `;
    expect(outputOf(`nt-api03-Ab3xAb3xAb3x${rest}`)).not.toContain("Ab3x");
    expect(outputOf(`token=Ab3xAb3x\n${rest}`)).not.toContain("Ab3x");
    expect(outputOf("12 files \nall fine \n")).toContain("12 files");
  });

  it("goes on past prose that names a key's first words", () => {
    const text = `PEM files start with -----BEGIN and then ${words(300)} `;
    expect(piecesOfText(text, true).join("")).toBe(text);
    expect(piecesOfText("a -----BEGIN PRIV", true).join("")).toBe("a ");
  });

  it("splits a long text in time that grows with its length alone", () => {
    const text = `${words(100_000)} `;
    const started = performance.now();
    expect(piecesOfText(text, true).join("")).toBe(text);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("stays within it however many parts there are", () => {
    const part = { type: "tool-Bash", state: "output-available", output: "word ".repeat(200) };
    const pieces = makePieces()(turnOf(...Array.from({ length: 10_000 }, () => ({ ...part }))));
    expect(sizeOf(pieces.map(({ body }) => body))).toBeLessThanOrEqual(TURN_BYTES);
  });

  it.each(["word", "\u6f22\u5b57", "\u0001\u0002"])(
    "stays within what one send may hold, of %j",
    (word) => {
      const parts = Array.from({ length: 200 }, (_, at) => ({
        type: "text",
        text: `${word} `.repeat(6_000 + at),
        state: "done",
      }));
      const size = sizeOf(makePieces()(turnOf(...parts)).map(({ body }) => body));
      expect(size).toBeGreaterThan(TURN_BYTES / 2);
      expect(size).toBeLessThan(TURN_BYTES + 1);
    },
  );
});
