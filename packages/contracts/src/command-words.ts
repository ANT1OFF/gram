import { actsIn, KEYS, KINDS, type Act, type Kind } from "./command-programs.ts";

/** What a command does, told from the command itself and never from what the agent says of it. */
export interface CommandWords {
  /** One sentence. */
  readonly says: string;
  /** What to know before saying yes, a few words each, the most serious first. */
  readonly marks: readonly string[];
  /** What the sentence can't promise, or what is delicate about it. */
  readonly caution?: string;
}

const NOT_READ = "Not fully checked";
const CUT_AT = 10_000;
const MOST_NAMED = 3;

const MARKS: Readonly<Partial<Record<Kind, string>>> = {
  deletes: "Deletes",
  sends: "Sends or publishes",
  changes: "Makes changes",
  unknown: NOT_READ,
  fetches: "Uses the internet",
};

const SECRETS =
  /(?:^|[/\s"'=@])\.(?:env|ssh|aws|netrc|npmrc|pgpass|git-credentials|kube|gnupg|docker)\b|id_rsa|id_ed25519|credential|secret|password|passwd|api_?key|auth\.json|\.pem\b|printenv|environ\b|\.config\/gh\b|\$\{?(?:\w*_)?(?:token|key|pat|auth)\b/i;

/** Whether `text` names something that can hold passwords or keys, such as `.env`. */
export const holdsSecrets = (text: string): boolean => SECRETS.test(text);

const RUNS_LATER =
  /(?:^|[/\s"'=~>])\.(?:zshrc|zprofile|zshenv|zlogin|bashrc|bash_profile|bash_login|profile|gitconfig|husky|envrc)\b|\.git\/(?:hooks|config)|\.github\/workflows|LaunchAgents|LaunchDaemons|\.config\/(?:fish|systemd|autostart)|\bcrontab|\/etc\/|authorized_keys/i;

/** Whether `text` names a file that other programs run or follow by themselves later. */
export const runsLater = (text: string): boolean => RUNS_LATER.test(text);
export const RUNS_LATER_WORDS = "It changes something that can run by itself later.";

const HINTS: readonly (readonly [readonly Kind[], RegExp, string])[] = [
  [
    ["deletes"],
    /\brm\b|rmtree|unlink|rmdir|\b(?:delete|remove)\b|\bdrop\b|truncate/i,
    "delete things",
  ],
  [
    ["sends", "fetches"],
    /https?:|curl|wget|requests|urllib|socket|fetch\(|\bssh\b|\bpush\b/i,
    "use the internet",
  ],
  [
    ["changes"],
    />|(?:open\([^)]*,|mode\s*=)\s*["'][wax]|write|\bmv\b|\bcp\b|\bsed\b.*-i/i,
    "change files",
  ],
  [
    [],
    /subprocess|os\.system|child_process|\beval\b|\bexec\b|\|\s*(?:ba|z)?sh\b/i,
    "start other programs",
  ],
];

const list = (parts: readonly string[]) =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

const phrase = (says: string, whats: readonly string[]) => {
  if (whats.length === 0) return says;
  const more = whats.length - MOST_NAMED;
  const all = whats.includes("files")
    ? [...whats.filter((what) => what !== "files"), whats.length > 1 ? "other files" : "files"]
    : whats;
  return `${says} ${list(more > 0 ? [...all.slice(0, MOST_NAMED), `${more} more`] : all)}`;
};

const sentence = (every: readonly Act[]) => {
  const beside = every.filter(({ folder }) => !folder);
  const acts = beside.length > 0 ? beside : every;
  const folders = every.flatMap(({ folder, what }) => (folder && what ? [what] : []));
  const moves = beside.length > 0 && every.some(({ folder }) => folder);
  const loud = acts.some(({ kind }) => kind !== "quiet")
    ? acts.filter(({ kind }) => kind !== "quiet")
    : acts;
  const at = loud.some(({ elsewhere }) => elsewhere) ? "starting in" : "in";
  const where = moves
    ? folders.length > 0
      ? `, ${at} ${folders[0]}`
      : ", and changes folder"
    : "";
  const said = new Map<string, Set<string>>();
  for (const kind of KINDS)
    for (const { says, what } of loud.filter((act) => act.kind === kind)) {
      const whats = said.get(says) ?? new Set();
      if (what !== undefined) whats.add(what);
      said.set(says, whats);
    }
  const words = list([...said].map(([says, whats]) => phrase(says, [...whats])));
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${where}.`;
};

const TOUCHES = /^(?:deletes|changes|sends)$/;
const leavesOut = (acts: readonly Act[]) => {
  const touches = acts.filter(({ kind }) => TOUCHES.test(kind));
  const named = new Map<string, Set<string | undefined>>();
  for (const { says, what } of touches) named.set(says, (named.get(says) ?? new Set()).add(what));
  return (
    touches.length > 0 &&
    ([...touches, ...acts.filter(({ folder }) => folder)].some(({ vague }) => vague) ||
      [...named.values()].some(({ size }) => size > MOST_NAMED))
  );
};

/** Whether a command came cut, so no page can show all of it. */
export const isCut = (command: string) => command.length >= CUT_AT;

/** Says in one sentence what a shell command does. What it can't read for certain, it says so. */
export function commandWords(command: string): CommandWords {
  const cut = isCut(command);
  const acts = cut ? undefined : actsIn(command);
  const unsure = !acts?.length || acts.some(({ kind }) => kind === "unknown");
  const kinds = new Set<Kind>(acts?.map(({ kind }) => kind));
  const vague = !unsure && leavesOut(acts);
  if (unsure || vague) kinds.add("unknown");
  const may = HINTS.flatMap(([told, pattern, words]) =>
    pattern.test(command) && !told.some((kind) => kinds.has(kind)) ? [words] : [],
  );
  const cautions = [
    ...(cut ? ["The command is too long to check."] : []),
    ...(unsure && !cut ? ["Not all that this does could be checked."] : []),
    ...(unsure && may.length > 0 ? [`It may ${list(may)}.`] : []),
    ...(vague ? ["Not everything it touches is named here."] : []),
    ...(unsure || vague ? ["Read the full command before you approve."] : []),
    ...((kinds.has("changes") || kinds.has("deletes") || unsure) && runsLater(command)
      ? [RUNS_LATER_WORDS]
      : []),
    ...(holdsSecrets(command) || acts?.some(({ what }) => what === KEYS)
      ? ["It touches something that can hold passwords or keys."]
      : []),
  ];
  return {
    says: acts?.length ? sentence(acts) : "Runs a script that can’t be described.",
    marks: KINDS.flatMap((kind) => (kinds.has(kind) ? (MARKS[kind] ?? []) : [])),
    ...(cautions.length > 0 && { caution: cautions.join(" ") }),
  };
}

/** Whether some of a command could not be read for certain. */
export const notAllRead = ({ marks }: CommandWords): boolean => marks.includes(NOT_READ);

const MOST_ADDED = 12;
const squeezed = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** The agent's own words for a command, unless they only repeat the command. */
export function ownWords(agentSays: string | undefined, command: string): string | undefined {
  if (agentSays === undefined) return undefined;
  const said = squeezed(agentSays.replace(/^(?:execute|run)\s*[`:]?/i, "").replaceAll("`", ""));
  const ran = squeezed(command.replaceAll("`", ""));
  const adds = said.length - Math.min(ran.length, said.length) > MOST_ADDED;
  const repeats =
    ran.startsWith(said) ||
    (!adds &&
      ((said.length >= 40 && ran.startsWith(said.slice(0, 40))) ||
        (ran.length >= 20 && said.includes(ran.slice(0, 60)))));
  return repeats ? undefined : agentSays;
}
