import { type CommandDisplay, DEVICE_GRANT_TTL_MS, displayCommand } from "@gram/contracts";
import { commandFacts, commandFactText, shownWord } from "./command-facts.ts";
import type { AskRequest } from "./gate.ts";

/**
 * What the ask window draws, worked out in the main process from what the gate asks. Every field
 * is text the page draws as text: what the app vouches for apart from what the server says, the
 * command as it will run, and the facts a parse of it gives.
 */
export interface AskView {
  /** "Run a command", "Read a file", "List a folder", "Use an app", "Use 2 apps". */
  readonly heading: string;
  readonly kind: AskRequest["approval"]["kind"] | "lend";
  /** What is offered, in the app's own words, where there is nothing to run or read. */
  readonly body?: string;
  /** The folder a command starts in, as this app resolved it. */
  readonly where?: CommandDisplay;
  /** Vouched for by this app. */
  readonly server: string;
  readonly folderPath: string;
  /** "You wrote to this thread from this computer at 14:02.", or that they haven't just now. */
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
  /** Why the agent says it wants this: its own words, drawn as the server's are and marked as its. */
  readonly agentSays?: CommandDisplay;
  /** The command, whole; for a read or a listing, the real path; for apps, their names and identities. */
  readonly target: CommandDisplay;
  readonly targetLabel: string;
  /** For a read: its size, in words. */
  readonly size?: string;
  /** What the command is made of. Never empty for a command, and never a verdict. */
  readonly facts: ReadonlyArray<string>;
  /** Always in sight: what of `facts` says more than which programs run, or what a yes to an app gives. */
  readonly notable: ReadonlyArray<string>;
  /** Warnings drawn above everything else. */
  readonly warnings: ReadonlyArray<string>;
  readonly allowLabel: string;
  readonly refuseLabel: string;
  /** The labels of longer yeses the app offers beside the plain one, which stays the prominent one. */
  readonly choices?: ReadonlyArray<string>;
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

/**
 * What to know of who else is in the thread. Somebody who only approved a call there, stopped it or
 * changed its plan counts too, so the sentence names both.
 */
export const ANOTHER_PERSON = "Another person wrote or did something in this thread";
/** The same, where nobody is known to have. */
export const WRITER_UNKNOWN = "Gram can't tell who wrote part of this thread";

const STEERS = ". That can steer what its agent does here, for as long as your yes lasts.";

export interface AskViewFor {
  readonly request: AskRequest;
  /** "this Mac" or "this computer". */
  readonly machine: string;
  /** The person's local clock, for the grant's time. */
  readonly local?: (ms: number) => string;
  /** When the folder's git HEAD or index changed since the last command allowed in it. */
  readonly folderChanged?: boolean;
}

const WORDS = {
  exec: { heading: "Run a command", target: "The command, as it will run", allow: "Run once" },
  read: { heading: "Read a file", target: "The real path", allow: "Read once" },
  list: { heading: "List a folder", target: "The real path", allow: "List once" },
  app: { heading: "Use an app", target: "The app", allow: "Allow" },
} as const;
const REFUSE = { exec: "Don't run", read: "Don't read", list: "Don't list", app: "Don't allow" };

export const askView = ({ request, machine, local = time, folderChanged }: AskViewFor): AskView => {
  const { approval } = request;
  const kind = approval.kind;
  const says = [
    {
      label: "Thread",
      display: saying(request.thread.title),
      ...(request.inChat === true ? { behind: true } : {}),
    },
    { label: "Workspace", display: saying(approval.workspace), behind: true },
  ];
  const agentSays =
    request.reason === undefined || request.reason === "" ? undefined : saying(request.reason);
  const heard = [
    ...says.map(({ display }) => display),
    ...(agentSays === undefined ? [] : [agentSays]),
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
    warnings.push((request.anotherPerson === true ? ANOTHER_PERSON : WRITER_UNKNOWN) + STEERS);
  if (heard.some((display) => display.hidden))
    warnings.push("What the server says has characters you can't see, drawn as codes.");
  if (heard.some((display) => looksAlike(wordsOf(display))))
    warnings.push("What the server says has letters that can look like others.");
  for (const label of request.use?.commands ?? [])
    warnings.push(
      `${label} can run any command as you. Nothing asks about each one, and Stop doesn't end what it started.`,
    );
  const several = (request.use?.apps ?? 1) > 1;
  const until = request.use?.until ?? request.grantIssuedAt + DEVICE_GRANT_TTL_MS;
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
  if (kind === "app")
    notable = [
      several
        ? "Sees these apps' windows, and clicks and types in them as you"
        : "Sees this app's windows, and clicks and types in them as you",
      ...(several ? ["Can take what one of them shows into another"] : []),
      request.use?.task === true
        ? `Until its task is done, ${local(until)} at the latest, or until you press Stop or lock ${machine}`
        : `Until ${local(until)}, or until you press Stop`,
    ];
  return {
    heading: several ? `Use ${request.use?.apps} apps` : WORDS[kind].heading,
    kind,
    server: approval.origin,
    folderPath: approval.folder,
    grantLine:
      request.grantIssuedAt === 0
        ? "You haven't written to this thread from here in the last few minutes."
        : `You wrote to this thread from ${machine} at ${local(request.grantIssuedAt)}.`,
    says,
    ...(agentSays === undefined ? {} : { agentSays }),
    ...(where === undefined ? {} : { where }),
    target: kind === "exec" || kind === "app" ? request.display : displayCommand(approval.target),
    targetLabel: several ? "The apps" : WORDS[kind].target,
    ...(request.size === undefined ? {} : { size: bytes(request.size) }),
    facts,
    notable,
    warnings,
    allowLabel: WORDS[kind].allow,
    refuseLabel: REFUSE[kind],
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
