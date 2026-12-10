import type { CompanionCommand } from "@gram/contracts";
import { create } from "zustand";

/** A push-to-talk key's press (`start`), release (`stop`), or one press that does either (`toggle`). */
export type TalkRequest = "start" | "stop" | "toggle";

type Talker = (request: TalkRequest) => void;

let talker: Talker | undefined;
let queued: TalkRequest | undefined;

/**
 * Hands a talk request to the chat's input, or keeps it until the input mounts: a key pressed
 * with the chat closed opens it, and the input listens once it's there. A release before then
 * drops the press it would have ended.
 */
export function requestTalk(request: TalkRequest): void {
  if (talker !== undefined) return talker(request);
  queued = request === "stop" ? undefined : request;
}

/** The chat's input takes talk requests until the returned stop; one kept for it comes at once. */
export function takeTalk(next: Talker): () => void {
  talker = next;
  const waiting = queued;
  queued = undefined;
  if (waiting !== undefined) next(waiting);
  return () => {
    if (talker === next) talker = undefined;
  };
}

export type MicPhase = "off" | "listening" | "finishing";

interface MicState {
  readonly phase: MicPhase;
  readonly level: () => number;
  set(phase: MicPhase, level?: () => number): void;
}

const silent = () => 0;

/** The companion's microphone, as its chat input's dictation has it, for the icon's ring. */
export const useCompanionMic = create<MicState>()((set) => ({
  phase: "off",
  level: silent,
  set: (phase, level) => set({ phase, level: level ?? silent }),
}));

/** What the chat does when a key outside Gram arrives, given whether the chat is open and focused. */
export type CommandEffect =
  | { readonly open: true; readonly talk?: TalkRequest }
  | { readonly open: false };

/**
 * `summon` opens the chat, or puts it back when it is already open with the focus; the talk keys
 * open it and listen.
 */
export function commandEffect(command: CompanionCommand, shown: boolean): CommandEffect {
  switch (command) {
    case "summon":
      return shown ? { open: false } : { open: true };
    case "talk":
      return { open: true, talk: "toggle" };
    case "talk-start":
      return { open: true, talk: "start" };
    case "talk-stop":
      return { open: true, talk: "stop" };
  }
}

const SPOKEN_MAX = 200;

/**
 * The start of a reply as it reads aloud: markdown and code dropped, cut at a sentence's end within
 * about `SPOKEN_MAX` characters, one or two sentences. `undefined` when nothing is left to say.
 */
export function spokenReply(markdown: string, max = SPOKEN_MAX): string | undefined {
  const plain = markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain === "") return undefined;
  const sentences = plain.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [plain];
  let said = "";
  for (const sentence of sentences.slice(0, 2)) {
    const next = `${said} ${sentence.trim()}`.trim();
    if (said !== "" && next.length > max) break;
    said = next;
  }
  if (said.length <= max) return said;
  const cut = said.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

/** Reads `text` aloud with the system's voice, cutting off whatever it was saying. */
export function speak(text: string): boolean {
  const synth = typeof window === "undefined" ? undefined : window.speechSynthesis;
  if (synth === undefined || typeof SpeechSynthesisUtterance === "undefined") return false;
  synth.cancel();
  synth.speak(new SpeechSynthesisUtterance(text));
  return true;
}

/** Stops reading aloud, for when the person starts talking. */
export function hush(): void {
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}
