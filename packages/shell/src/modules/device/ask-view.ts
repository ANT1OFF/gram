import { type CommandDisplay, displayCommand } from "@gram/contracts";
import { commandFacts, commandFactText, shownWord } from "./command-facts.ts";
import type { AskRequest } from "./gate.ts";

/**
 * What the ask window draws, worked out in the main process from what the gate asks. Every field
 * is text the page draws as text: what the app vouches for apart from what the server says, the
 * command as it will run, and the facts a parse of it gives.
 */
export interface AskView {
  /** "Run a command", "Read a file", "List a folder". */
  readonly heading: string;
  readonly kind: "exec" | "read" | "list" | "lend";
  /** What is offered, in the app's own words, where there is nothing to run or read. */
  readonly body?: string;
  /** The folder a command starts in, as this app resolved it. */
  readonly where?: CommandDisplay;
  /** Vouched for by this app. */
  readonly server: string;
  readonly folderPath: string;
  /** "You wrote to this thread from this computer at 14:02." */
  readonly grantLine: string;
  /**
   * The server's word, each drawn so nothing in it hides. `behind` ones wait under Details; what
   * is odd about any of them is a warning, which never does.
   */
  readonly says: ReadonlyArray<{
    readonly label: string;
    readonly display: CommandDisplay;
    readonly behind?: boolean;
  }>;
  /** The command, whole; for a read or a listing, the real path. */
  readonly target: CommandDisplay;
  readonly targetLabel: string;
  /** For a read: its size, in words. */
  readonly size?: string;
  /** What the command is made of. Never empty for a command, and never a verdict. */
  readonly facts: ReadonlyArray<string>;
  /** Those of `facts` that say more than which programs run: always in sight. */
  readonly notable: ReadonlyArray<string>;
  /** Warnings drawn above everything else. */
  readonly warnings: ReadonlyArray<string>;
  readonly allowLabel: string;
  readonly refuseLabel: string;
}

const time = (ms: number): string => {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
};

const bytes = (size: number): string =>
  size < 1024
    ? `${size} bytes`
    : size < 1024 * 1024
      ? `${(size / 1024).toFixed(1)} KB`
      : `${(size / 1024 / 1024).toFixed(1)} MB`;

/** Most of what the server says that is drawn: the rest is cut, so the command stays in view. */
export const ASK_SAYS_MOST = 160;

const saying = (text: string): CommandDisplay => {
  const characters = Array.from(text);
  return displayCommand(
    characters.length > ASK_SAYS_MOST ? `${characters.slice(0, ASK_SAYS_MOST).join("")}...` : text,
  );
};

const LETTERS_NOBODY_MISTAKES =
  /^(?:[\x20-\x7e]|(?![\u0131\u017f])[\u00a1-\u017f]|[\u2010-\u2015\u2018-\u201f\u2022\u2026\u20ac\u2190-\u2193]|\p{Extended_Pictographic})*$/u;

/**
 * Whether words have letters that can pass for others: any script but Latin, and Latin's own odd
 * forms. Accented letters, dashes, quotes, dots and emoji, which names and titles are full of, pass
 * for nothing else. For words only: a command or a path is told by `nonAscii`, which lets none by.
 */
export const looksAlike = (text: string): boolean => !LETTERS_NOBODY_MISTAKES.test(text);

const wordsOf = (display: CommandDisplay): string =>
  display.pieces.map((piece) => (piece.kind === "text" ? piece.text : "")).join("");

export interface AskViewFor {
  readonly request: AskRequest;
  /** "this Mac" or "this computer". */
  readonly machine: string;
  /** The person's local clock, for the grant's time. */
  readonly local?: (ms: number) => string;
  /** When the folder's git HEAD or index changed since the last command allowed in it. */
  readonly folderChanged?: boolean;
}

export const askView = ({ request, machine, local = time, folderChanged }: AskViewFor): AskView => {
  const { approval } = request;
  const kind = approval.kind;
  const says = [
    ...(request.reason === undefined || request.reason === ""
      ? []
      : [{ label: "Why", display: saying(request.reason) }]),
    { label: "Thread", display: saying(request.thread.title) },
    { label: "Workspace", display: saying(approval.workspace), behind: true },
  ];
  const where = kind === "exec" ? displayCommand(approval.target) : undefined;
  const warnings: Array<string> = [];
  if (request.display.hidden) warnings.push("This has characters you can't see, drawn as codes.");
  if (request.display.nonAscii)
    warnings.push("This has letters outside plain English text, which can look like others.");
  if (where?.hidden === true)
    warnings.push("The folder's name has characters you can't see, drawn as codes.");
  if (where?.nonAscii === true)
    warnings.push(
      "The folder's name has letters outside plain English, which can look like others.",
    );
  if (request.othersWrote)
    warnings.push("The server says someone else also wrote to this thread since you did.");
  if (says.some(({ display }) => display.hidden))
    warnings.push("What the server says has characters you can't see, drawn as codes.");
  if (says.some(({ display }) => looksAlike(wordsOf(display))))
    warnings.push("What the server says has letters that can look like others.");
  let facts: ReadonlyArray<string> = [];
  let notable: ReadonlyArray<string> = [];
  if (kind === "exec") {
    const parsed = commandFacts(approval.command, {
      folder: approval.folder,
      cwd: approval.target,
    });
    const unread = parsed.parsed
      ? []
      : ["Gram couldn't read this command whole. Read it yourself."];
    const programs =
      parsed.programs.length > 0 ? [`Runs ${parsed.programs.map(shownWord).join(", ")}`] : [];
    const rest = [
      ...parsed.facts.map(commandFactText),
      ...(folderChanged === true
        ? ["The folder changed since you last allowed a command here."]
        : []),
    ];
    facts = [...unread, ...programs, ...rest];
    if (facts.length === 0) facts = ["Runs nothing Gram can name."];
    notable = facts.filter((fact) => !programs.includes(fact));
  }
  return {
    heading: kind === "exec" ? "Run a command" : kind === "read" ? "Read a file" : "List a folder",
    kind,
    server: approval.origin,
    folderPath: approval.folder,
    grantLine: `You wrote to this thread from ${machine} at ${local(request.grantIssuedAt)}.`,
    says,
    ...(where === undefined ? {} : { where }),
    target: kind === "exec" ? request.display : displayCommand(approval.target),
    targetLabel: kind === "exec" ? "The command, as it will run" : "The real path",
    ...(request.size === undefined ? {} : { size: bytes(request.size) }),
    facts,
    notable,
    warnings,
    allowLabel: kind === "exec" ? "Run once" : kind === "read" ? "Read once" : "List once",
    refuseLabel: kind === "exec" ? "Don't run" : kind === "read" ? "Don't read" : "Don't list",
  };
};

/** What is asked where there is nothing to run or read yet: an offer, in the app's own words. */
export const offerView = (offer: {
  readonly heading: string;
  readonly body: string;
  readonly allowLabel: string;
  readonly refuseLabel: string;
}): AskView => ({
  ...offer,
  kind: "lend",
  server: "",
  folderPath: "",
  grantLine: "",
  says: [],
  target: { pieces: [], hidden: false, nonAscii: false },
  targetLabel: "",
  facts: [],
  notable: [],
  warnings: [],
});
