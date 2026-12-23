import { pythonReads } from "./command-python.ts";
import { stepsOf, type Step, type Word } from "./command-shell.ts";

/** How much a part of a command matters, the most serious first. */
export const KINDS = [
  "deletes",
  "sends",
  "changes",
  "unknown",
  "fetches",
  "reads",
  "quiet",
] as const;
export type Kind = (typeof KINDS)[number];

/** One thing a command does: `says` it in a few words, about `what`. */
export interface Act {
  readonly kind: Kind;
  readonly says: string;
  readonly what?: string;
  /** Whether `what` leaves out something it touches. */
  readonly vague?: true;
  /** Where the acts beside it happen, for a step that only changes folder. */
  readonly folder?: true;
  /** Whether `what` names a folder of its own, reached from where an earlier `cd` went. */
  readonly elsewhere?: true;
}

/** What a command that lists its settings reads. */
export const KEYS = "settings that can hold keys";

type Program = (args: readonly Word[], step: Step) => readonly Act[] | undefined;

const SHOWN = /^[\w./~@+-]{1,60}$/;
const FILLED: Word = { text: "", loose: true, before: "", splits: true };
const isFlag = ({ text }: Word) => text.startsWith("-") && text !== "-";
const names = (words: readonly Word[]) => words.filter((word) => !isFlag(word));
const given = (args: readonly Word[], pattern: RegExp) =>
  args.some(({ text }) => pattern.test(text));

const PLACES: Readonly<Record<string, string>> = {
  ".": "this folder",
  "..": "the folder above",
  "~": "your home folder",
  "/": "the whole disk (/)",
};
const placeOf = (path: string) => {
  const bare = path.length > 1 ? path.replace(/\/$/, "") : path;
  if (/^(?:\.\.\/)+\.\.$/.test(bare)) return `the folder ${bare.split("/").length} levels above`;
  return Object.hasOwn(PLACES, bare) ? PLACES[bare]! : path;
};
const isShown = ({ text, loose }: Word) => !loose && SHOWN.test(text);
const about = (kind: Kind, says: string, words: readonly Word[], otherwise: string): Act[] => {
  const shown = words.filter(isShown).map(({ text }) => ({ kind, says, what: placeOf(text) }));
  return shown.length > 0 && shown.length === words.length
    ? shown
    : [...shown, { kind, says, what: otherwise, vague: true }];
};

const targets = (args: readonly Word[]) => {
  const end = args.findIndex(({ text, loose }) => text === "--" && !loose);
  const before = names(end < 0 ? args : args.slice(0, end));
  const unread = args.filter((word) => isFlag(word) && word.loose);
  return [...before, ...unread, ...(end < 0 ? [] : args.slice(end + 1))];
};
const withoutValues = (args: readonly Word[], flags: RegExp) =>
  args.filter((_, at) => !flags.test(args[at - 1]?.text ?? ""));
const onFiles =
  (kind: Kind, says: string, otherwise = "files"): Program =>
  (args) =>
    about(kind, says, targets(args), otherwise);

const toPlace =
  (says: string): Program =>
  (args) => {
    const words = targets(args);
    const to = words.at(-1);
    const from = words.slice(0, -1);
    const known = args.every(
      (word) => !isFlag(word) || /^(?:-[aAfinpPrRsuvLHT]+|--)$/.test(word.text),
    );
    if (!known || to === undefined || from.length === 0 || !isShown(to))
      return [{ kind: "changes", says, what: "files", vague: true }];
    const told = from.length <= 3 && from.every(isShown);
    const what = told ? from.map(({ text }) => placeOf(text)).join(" and ") : "files";
    return [
      {
        kind: "changes",
        says,
        what: `${what} to ${placeOf(to.text)}`,
        ...(told ? {} : { vague: true }),
      },
    ];
  };

const WHO = /^(?:[ugoa]*[-+=][rwxXst]*(?:,[ugoa]*[-+=][rwxXst]*)*|[0-7]{3,4}|[\w.-]*:?[\w.-]*)$/;
const changesWho: Program = (args) => {
  const [who, ...files] = args.filter(
    ({ text }) => !/^-(?:[RfvchHLP]+|-[a-z-]+)$/.test(text) && text !== "--",
  );
  return who !== undefined && !who.loose && WHO.test(who.text) && files.length > 0
    ? about("changes", "changes who can use", files, "files")
    : [{ kind: "changes", says: "changes who can use", what: "files", vague: true }];
};
const shred: Program = (args) =>
  about(
    "deletes",
    "deletes",
    targets(withoutValues(args, /^(?:-[fuvxz]*[ns]|--(?:iterations|size))$/)),
    "files",
  );
const truncate: Program = (args) =>
  about(
    "deletes",
    "cuts short",
    targets(withoutValues(args, /^(?:-[sr]|--(?:size|reference))$/)),
    "files",
  );

const FOLDER = /^(?!-)[\w./~@+-]{1,120}$/;
const inFolder = (word: Word | undefined): Act =>
  word !== undefined && !word.loose && FOLDER.test(word.text)
    ? {
        kind: "quiet",
        says: "goes to",
        what: word.text === "/" ? "/" : placeOf(word.text),
        folder: true,
      }
    : { kind: "quiet", says: "goes to", what: "another folder", folder: true, vague: true };
const cd: Program = (args) => [args.length === 1 ? inFolder(args[0]) : inFolder(undefined)];
const always =
  (kind: Kind, says: string, what?: string): Program =>
  () => [{ kind, says, ...(what === undefined ? {} : { what }) }];

const isPlain = (word: Word | undefined): word is Word =>
  word !== undefined && !word.loose && !word.splits;
const everyOne = (words: readonly Word[], pattern: RegExp) =>
  words.every((word) => isPlain(word) && pattern.test(word.text));

const only =
  (flags: RegExp, program: Program): Program =>
  (args, step) =>
    args.every((word) => !word.loose && (!isFlag(word) || flags.test(word.text)))
      ? program(args, step)
      : undefined;

const NOTHING: Step = { words: [], writes: [] };
const quiet = always("quiet", "prints text");
const works = always("quiet", "works on text");
const lists = always("reads", "lists", "files");
const reads: Program = (args) => {
  const files = names(args).filter(({ text }) => !/^\d+$/.test(text));
  return files.length > 0 ? about("reads", "reads", files, "files") : works(args, NOTHING);
};

const inner = (words: readonly Word[], step: Step) => actsOf({ ...step, words, writes: [] });

const shell: Program = (args, step) => {
  const [flag, script, ...rest] = args;
  if (flag && !isPlain(flag)) return undefined;
  const text = flag === undefined ? step.fed : /^-[elux]*c$/.test(flag.text) ? script : undefined;
  if (!isPlain(text) || rest.length > 0) return undefined;
  return actsIn(text.text);
};

const python: Program = (args, step) => {
  const from = args.findIndex((word) => !isPlain(word) || !/^-[IuBsE]$/.test(word.text));
  const [flag, script] = from < 0 ? [] : args.slice(from);
  if (flag && !isPlain(flag)) return undefined;
  const text =
    flag === undefined || flag.text === "-" ? step.fed : flag.text === "-c" ? script : undefined;
  const found = isPlain(text) ? pythonReads(text.text) : undefined;
  return (
    found && [
      {
        kind: "reads",
        says: `runs a Python script that ${found.files ? "reads files and prints what it finds" : "prints a result"}`,
      },
    ]
  );
};

const SED_SHOWS =
  /^(?:[\d,$]*p|s([/|#,])(?:(?!\1)[^\n\\]|\\.)*\1(?:(?!\1)[^\n\\]|\\.)*\1[gIip\d]*)$/;
const sed: Program = (args) => {
  if (args.some(({ loose }) => loose)) return undefined;
  const inPlace = given(args, /^(?:-[nEr]*i|--in-place)/);
  const flags = args.filter(isFlag);
  if (!flags.every(({ text }) => /^(?:-[nEr]+|-[nEr]*i(?:\.\w+)?)$/.test(text))) return undefined;
  const [script, ...files] = names(args);
  if (!isPlain(script) || !SED_SHOWS.test(script.text)) return undefined;
  return inPlace ? about("changes", "changes", files, "files") : reads(files, NOTHING);
};

const awk: Program = (args) => {
  const rest = [...args];
  while (rest[0] && /^-(?:F|v)/.test(rest[0].text))
    if (rest.splice(0, rest[0].text.length === 2 ? 2 : 1).some(({ splits }) => splits))
      return undefined;
  const [script, ...files] = rest;
  if (!isPlain(script) || isFlag(script)) return undefined;
  if (
    /system|getline|close|[|>@\r]|\\\n/.test(script.text) ||
    files.some((file) => file.loose || isFlag(file))
  )
    return undefined;
  return reads(files, NOTHING);
};

const FIND_TAKES =
  /^-(?:i?name|i?path|i?regex|regextype|i?wholename|x?type|maxdepth|mindepth|[acm]time|[acm]min|newer(?:[aBcm][aBcmt])?|size|perm|user|group|samefile|links|inum|printf)$/;
const FIND_FLAGS =
  /^-(?:[aoLHPE]|and|or|not|depth|empty|print|print0|ls|prune|quit|xdev|mount|follow|readable|writable|executable|true|false|delete)$/;
const find: Program = (args, step) => {
  const acts: Act[] = [{ kind: "reads", says: "lists", what: "files" }];
  for (let at = 0; at < args.length; at += 1) {
    const { text, loose } = args[at]!;
    if (loose) return undefined;
    if (/^-exec(?:dir)?$/.test(text)) {
      const stop = args.findIndex(
        (word, index) =>
          index > at &&
          (word.text === ";" || (word.text === "+" && args[index - 1]?.text === "{}")),
      );
      const each = stop < 0 ? undefined : inner(args.slice(at + 1, stop).map(onEach), step);
      if (!each) return undefined;
      acts.push(...each);
      at = stop;
    } else if (FIND_TAKES.test(text)) {
      const value = args[(at += 1)];
      if (!isPlain(value) || (isFlag(value) && !/^-\d+[a-zA-Z]?$/.test(value.text)))
        return undefined;
    } else if (isFlag(args[at]!) && !FIND_FLAGS.test(text)) return undefined;
    if (text === "-delete")
      acts.push({ kind: "deletes", says: "deletes", what: "files it finds", vague: true });
  }
  return acts;
};
const onEach = (word: Word): Word =>
  word.text.includes("{}") ? { ...word, loose: true, before: "", splits: true } : word;

const xargs: Program = (args, step) => {
  const rest = [...args];
  let place: string | undefined;
  while (rest[0] && isFlag(rest[0])) {
    const flag = rest.shift();
    if (!isPlain(flag)) return undefined;
    const { text } = flag;
    if (/^-I./.test(text)) place = text.slice(2);
    else if (/^-[nPI]$/.test(text)) {
      const value = rest.shift();
      if (!isPlain(value)) return undefined;
      if (text === "-I") place = value.text;
    } else if (!/^-(?:0|r|0r|r0|n\d+|P\d+)$/.test(text)) return undefined;
  }
  if (rest.length === 0) return quiet([], step);
  if (place === undefined) return inner([...rest, FILLED], step);
  const filled = place;
  return inner(
    rest.map((word) =>
      word.text.includes(filled) ? { ...word, loose: true, before: "", splits: true } : word,
    ),
    step,
  );
};

const GIT_READS = /^(?:status|log|diff|show|blame|rev-parse|ls-files|shortlog|describe|rev-list)$/;
const GIT_READ_FLAGS =
  /^(?:-[SGL].*|-[A-Za-z\d][\w.:,%~^/-]*|--|--(?:oneline|stat|shortstat|numstat|name-only|name-status|graph|decorate|all|branches|remotes|tags|format|pretty|abbrev|abbrev-commit|abbrev-ref|since|until|after|before|author|committer|grep|max-count|skip|reverse|no-merges|merges|first-parent|follow|cached|staged|color|no-color|patch|no-patch|summary|porcelain|short|branch|show-toplevel|verify|quiet|git-dir|is-inside-work-tree|others|exclude-standard|modified|deleted|left-right|count|always|dirty|long|word-diff|unified|diff-filter|check|ignore-all-space|ignore-space-change|no-renames|find-renames|date|merge-base|exit-code|minimal|topo-order|date-order|symbolic-full-name|ignored|untracked-files|no-ext-diff|no-textconv|show-prefix|show-cdup|full-index|exact-match|match)(?:=.*)?)$/s;
const GIT_FLAGS =
  /^(?:-[Aabcmqu]|-am|--|--(?:all|amend|no-edit|no-verify|quiet|allow-empty|no-ff|ff-only|abort|continue|skip|onto|staged|cached))$/;
const GIT_REMOTE_FLAGS =
  /^(?:-[pqtuv]|--(?:prune|quiet|tags|no-tags|all|set-upstream|single-branch|rebase|no-rebase|ff-only|depth=\d+|no-verify|dry-run))$/;
const FORCES =
  /^(?:-[fd]|--force|--force-with-lease(?:=[\w./:-]+)?|--delete|--prune|--mirror|\+[\w./:@-]+|:[\w./-]+)$/;
const said = (kind: Kind, says: string, what: string): Act => ({ kind, says, what });

const repository = (words: readonly Word[]) => {
  const [where] = names(words);
  if (!where || where.text === "origin") return "the shared repository";
  const host = hostOf(where);
  if (host) return `a repository at ${host}`;
  return /^[\w.-]{1,30}$/.test(where.text) ? `the repository “${where.text}”` : undefined;
};

const NO_CHECKS = " without the checks it has";
const gitRemote = (sub: string, more: readonly Word[]): readonly Act[] | undefined => {
  const known = more.every(
    (word) =>
      isPlain(word) &&
      (GIT_REMOTE_FLAGS.test(word.text) ||
        (sub === "push" && (FORCES.test(word.text) || /^\w[\w./-]*:\w[\w./-]*$/.test(word.text))) ||
        /^(?:https:\/\/[\w.-]+(?::\d+)?\/)?\w[\w./-]*$/.test(word.text)),
  );
  const where = known ? repository(more.filter(({ text }) => !FORCES.test(text))) : undefined;
  if (where === undefined) return undefined;
  const unchecked = given(more, /^--no-verify$/) ? NO_CHECKS : "";
  if (sub === "push")
    return given(more, FORCES)
      ? [said("deletes", "can overwrite or delete", `commits in ${where}${unchecked}`)]
      : [said("sends", "sends", `commits to ${where}${unchecked}`)];
  const fetched = said("fetches", "fetches", `commits from ${where}`);
  return sub === "fetch" && !given(more, /^(?:-p|--prune)$/)
    ? [fetched]
    : [fetched, said("changes", "changes", "the local copy of the code")];
};

const readsHistory = always("reads", "reads", "the code’s history");

const git: Program = (args) => {
  if (isPlain(args[0]) && args[0].text === "-C") {
    const acts = args[1]?.splits ? undefined : git(args.slice(2), NOTHING);
    const { what: where, vague } = inFolder(args[1]);
    return acts?.map((act) => ({
      ...act,
      what: `${act.what} in ${where}`,
      ...(vague ? { vague } : {}),
      elsewhere: true,
    }));
  }
  const [first, ...more] = args;
  if (!isPlain(first)) return undefined;
  const sub = first.text;
  if (sub === "--no-pager") return git(more, NOTHING);
  if (GIT_READS.test(sub)) return only(GIT_READ_FLAGS, readsHistory)(more, NOTHING);
  if (sub === "branch" && everyOne(more, /^(?:-[arv]+|--show-current|--list|--all)$/))
    return [said("reads", "lists", "branches")];
  if (sub === "remote" && everyOne(more, /^-v$/))
    return [said("reads", "lists", "where the code is kept")];
  if (/^(?:push|fetch|pull|clone)$/.test(sub)) return gitRemote(sub, more);
  if (
    /^(?:rm|clean|reset|restore)$/.test(sub) ||
    (sub === "checkout" && more[0]?.text !== "-b") ||
    (sub === "stash" && given(more, /^(?:drop|clear|pop)$/)) ||
    (/^(?:branch|tag)$/.test(sub) && given(more, /^(?:-[dDfM]|--delete|--force)$/))
  )
    return [said("deletes", "can throw away", "local changes")];
  for (let at = 0; at < more.length; at += 1) {
    const word = more[at]!;
    if (word.loose || (isFlag(word) && !GIT_FLAGS.test(word.text))) return undefined;
    if (/^(?:commit|tag|merge)$/.test(sub) && /^-a?m$/.test(word.text))
      if (more[(at += 1)]?.splits) return undefined;
  }
  return /^(?:add|commit|checkout|switch|merge|rebase|stash|tag|init|cherry-pick|revert|mv|branch)$/.test(
    sub,
  )
    ? [
        said(
          "changes",
          "changes",
          `the local copy of the code${given(more, /^(?:--no-verify|-n)$/) ? NO_CHECKS : ""}`,
        ),
      ]
    : undefined;
};

const API_HEADER = /^(?:accept|x-github-api-version|content-type)\s*:/i;
const API_VALUES = /^(?:-[HqtXfF]|--(?:header|jq|template|cache|method|field|raw-field|input))$/;
const ghApi = (args: readonly Word[]): readonly Act[] | undefined => {
  const paths: string[] = [];
  let method: string | undefined;
  let gives = false;
  let hands = false;
  for (let at = 0; at < args.length; at += 1) {
    const { text, loose, splits } = args[at]!;
    if (loose || splits) return undefined;
    if (API_VALUES.test(text)) {
      const value = args[(at += 1)];
      if (!value || value.splits) return undefined;
      if (/^(?:-H|--header)$/.test(text) && !API_HEADER.test(value.text)) return undefined;
      if (/^(?:-X|--method)$/.test(text)) {
        if (method !== undefined || value.loose) return undefined;
        method = value.text.toUpperCase();
      }
      if (/^(?:-[fF]|--(?:raw-)?field|--input)$/.test(text)) gives = true;
      if (value.loose || /=@/.test(value.text) || text === "--input") hands ||= gives;
    } else if (!text.startsWith("-")) paths.push(text);
    else if (!/^(?:-i|--(?:include|paginate|slurp|silent))$/.test(text)) return undefined;
  }
  if (paths.length !== 1 || /graphql|:/i.test(paths[0]!)) return undefined;
  if (method === "DELETE") return [said("deletes", "deletes", "something on GitHub")];
  return (method ?? (gives ? "POST" : "GET")) === "GET" && !hands
    ? [said("reads", "reads", "from GitHub")]
    : [said("sends", "changes", "something on GitHub")];
};

const GH_DOES: Readonly<Record<string, string>> = {
  create: "opens",
  merge: "merges",
  close: "closes",
  comment: "comments on",
};
const GH_THINGS: Readonly<Record<string, string>> = {
  pr: "a pull request",
  issue: "an issue",
  release: "a release",
};
const gh: Program = ([group, verb, ...rest]) => {
  if (!isPlain(group) || !isPlain(verb)) return undefined;
  if (group.text === "api") return ghApi([verb, ...rest]);
  if (
    !/^(?:pr|issue|release|workflow|run|repo|label)$/.test(group.text) ||
    !/^[a-z-]+$/.test(verb.text)
  )
    return undefined;
  if (/^(?:view|list|status|diff|checks)$/.test(verb.text))
    return [said("reads", "reads", "from GitHub")];
  if (/^(?:clone|checkout|download)$/.test(verb.text) || isFlag(verb)) return undefined;
  if (verb.text === "delete") return [said("deletes", "deletes", `a ${group.text} on GitHub`)];
  if (
    verb.text.startsWith("delete") ||
    rest.some(({ text, loose }) => loose || /^(?:-\w*d|--del)/.test(text))
  )
    return [
      said("deletes", "changes or deletes", `${GH_THINGS[group.text] ?? "something"} on GitHub`),
    ];
  if (group.text === "repo" && given(rest, /^--(?:visibility|public|private|internal)\b/))
    return [said("sends", "changes", "who can see a repository on GitHub")];
  if (group.text === "pr" && verb.text === "merge" && given(rest, /^--admin\b/))
    return [said("sends", "merges", "a pull request on GitHub past the rules that protect it")];
  const thing = GH_THINGS[group.text];
  const does = Object.hasOwn(GH_DOES, verb.text) ? GH_DOES[verb.text] : undefined;
  return [
    thing && does
      ? said("sends", does, `${thing} on GitHub`)
      : said("sends", "changes", "something on GitHub"),
  ];
};

const PLAIN_CURL =
  /^-[sSLfkivgI]+$|^--(?:silent|show-error|location|fail|fail-with-body|compressed|head)$/;
const VALUE_CURL =
  /^(?:-[sSLfkivgI]*[dXoHumwFTA]|--(?:data|data-raw|data-binary|data-urlencode|json|request|output|header|user|user-agent|max-time|connect-timeout|retry|write-out|form|upload-file))$/;
const hostOf = ({ text, loose, before }: Word) =>
  (loose
    ? /^https?:\/\/([\w.-]+(?::\d+)?)\//i.exec(before ?? "")
    : /^https?:\/\/([\w.-]+(?::\d+)?)(?:\/[^\\]*)?$/i.exec(text))?.[1]?.toLowerCase();

const curl: Program = (args) => {
  const hosts: (string | undefined)[] = [];
  const acts: Act[] = [];
  let sends = false;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (word.loose && (word.splits || !/^https?:/i.test(word.before ?? ""))) return undefined;
    if (word.loose) sends = true;
    if (!isFlag(word)) hosts.push(hostOf(word));
    else if (VALUE_CURL.test(word.text)) {
      const value = args[(at += 1)];
      if (!value || value.splits || value.text.includes("output{")) return undefined;
      if (/(?:w|write-out)$/.test(word.text) && value.text.startsWith("@")) return undefined;
      if (value.loose || value.text.startsWith("@") || /method-override/i.test(value.text))
        sends = true;
      if (/(?:[dFT]|data.*|json|form|upload-file)$/.test(word.text)) sends = true;
      if (/(?:X|request)$/.test(word.text) && !/^(?:GET|HEAD)$/i.test(value.text)) sends = true;
      if (/(?:o|output)$/.test(word.text) && !["-", "/dev/null"].includes(value.text))
        acts.push(...about("changes", "writes", [value], "a file"));
    } else if (!PLAIN_CURL.test(word.text)) return undefined;
  }
  if (hosts.length === 0) return undefined;
  for (const host of hosts)
    acts.push({
      kind: sends ? "sends" : "fetches",
      says: sends ? "sends data to" : "fetches from",
      what: host ?? "an address it doesn’t show plainly",
    });
  return acts;
};

const installs =
  (verbs: RegExp): Program =>
  ([verb, ...rest]) =>
    isPlain(verb) &&
    verbs.test(verb.text) &&
    everyOne(rest, /^(?:-[DgrUyEq]|--[a-z][a-z-]*|[@\w][\w@^~./-]*)$/)
      ? [said("changes", "installs", "packages from the internet, which can run their own code")]
      : undefined;

const NUMBER_TEST = /^-(?:eq|ne|lt|le|gt|ge)$/;
const ASKS_ONE = /^-[bcdefghknprsuwxzGLNOS]$/;
const ASKS_TWO = /^(?:==?|!=|-(?:eq|ne|lt|le|gt|ge|nt|ot|ef))$/;
const test: Program = (args, step) => {
  const parts = [...args];
  const close = { "[": "]", "[[": "]]" }[step.words[0]?.text ?? ""];
  if (close !== undefined && parts.pop()?.text !== close) return undefined;
  if (parts.some(({ splits, text }) => splits || /^\]\]?$/.test(text))) return undefined;
  if (isPlain(parts[0]) && parts[0].text === "!") parts.shift();
  const [first, second, third, ...more] = parts;
  const known = third
    ? more.length === 0 &&
      isPlain(second) &&
      ASKS_TWO.test(second.text) &&
      (!NUMBER_TEST.test(second.text) || everyOne([first!, third], /^\d+$/))
    : second === undefined ||
      (isPlain(first) &&
        ASKS_ONE.test(first.text) &&
        (first.text !== "-t" || everyOne([second], /^\d+$/)));
  return known ? quiet(args, step) : undefined;
};
const date: Program = (args, step) => {
  for (let at = 0; at < args.length; at += 1) {
    const { text, loose, splits } = args[at]!;
    if (loose || splits) return undefined;
    if (text === "-d" && args[at + 1] && !args[at + 1]!.splits) at += 1;
    else if (!/^(?:\+.*|-[uR]|-I\w*)$/s.test(text)) return undefined;
  }
  return quiet(args, step);
};
const FILLS_TEXT = /%%|%[-\d.]*[sbqc]/g;
const printf: Program = (args, step) => {
  const [first, ...values] = args;
  const counts = !isPlain(first) || first.text.replaceAll(FILLS_TEXT, "").includes("%");
  if (counts && !everyOne(values, /^-?[\d.]+$/)) return undefined;
  const starts = first?.loose ? (first.before ?? "") : (first?.text ?? "");
  return starts === "" || starts.startsWith("-") ? undefined : quiet(args, step);
};
const set: Program = (args, step) =>
  args.length === 0
    ? [said("reads", "reads", KEYS)]
    : exactly(/^(?:[-+][eux]+|[-+][eux]*o|pipefail)$/, quiet)(args, step);
const JQ_FLAGS =
  /^(?:-[nrjaescCMSR]+|--|--(?:null-input|raw-output0?|join-output|ascii-output|exit-status|slurp|raw-input|compact-output|color-output|monochrome-output|sort-keys|tab|stream|stream-errors|seq|unbuffered|args|jsonargs|arg|argjson|slurpfile|rawfile|indent))$/;
const jq: Program = (args, step) => {
  let script: Word | undefined;
  for (let at = 0; at < args.length; at += 1) {
    const word = args[at]!;
    if (!isPlain(word) || (isFlag(word) && !JQ_FLAGS.test(word.text))) return undefined;
    if (!isFlag(word)) script ??= word;
    const takes = /^--(?:arg|argjson|slurpfile|rawfile)$/.test(word.text) ? 2 : 0;
    const values = args.slice(at + 1, at + 1 + (word.text === "--indent" ? 1 : takes));
    if (values.some(({ splits }) => splits)) return undefined;
    at += values.length;
  }
  if (script && /(?<![.\w])(?:import|include)\b/.test(script.text)) return undefined;
  return given(args, /(?<![.\w])(?:env|ENV)\b/)
    ? [said("reads", "reads", KEYS)]
    : works(args, step);
};
const uniq: Program = (args, step) =>
  names(args).length < 2 && everyOne(args, /^(?:-[cduiz]+|-[fsw]\d+|[^-].*)$/s)
    ? works(args, step)
    : undefined;

const wrapped =
  (skip: RegExp | undefined): Program =>
  ([first, ...rest], step) =>
    first === undefined
      ? undefined
      : skip === undefined
        ? inner([first, ...rest], step)
        : isPlain(first) && skip.test(first.text)
          ? inner(rest, step)
          : undefined;

const exactly =
  (words: RegExp, program: Program): Program =>
  (args, step) =>
    everyOne(args, words) ? program(args, step) : undefined;
const SORT_FLAGS =
  /^(?:-[bdfghiMnRrsuVcCmz]*(?:k[\d.,bdfghiMnRrV]*|t.?)?|--(?:reverse|unique|numeric-sort|human-numeric-sort|version-sort|ignore-case|(?:key|field-separator)=.*))$/s;
const RG_FLAGS =
  /^(?:-[aiIlLcnNoqsSuvwxFPUH0.]*(?:[ABCmgtTeMrdfj].*)?|--|--(?:files|hidden|no-ignore|no-ignore-vcs|glob|iglob|type|type-not|count|count-matches|json|stats|sort|sortr|max-count|context|after-context|before-context|line-number|no-line-number|no-heading|heading|color|multiline|multiline-dotall|files-with-matches|files-without-match|ignore-case|smart-case|case-sensitive|fixed-strings|word-regexp|line-regexp|pcre2|no-filename|with-filename|max-depth|follow|only-matching|replace|trim|text|invert-match|max-columns|vimgrep|no-messages|no-config|null|passthru|regexp)(?:=.*)?)$/s;

const EVERY: readonly (readonly [string, Program])[] = [
  ["cat head tail wc stat nl tac md5sum sha1sum sha256sum strings od hexdump diff cmp comm", reads],
  ["ls du df", lists],
  ["grep egrep fgrep", always("reads", "searches", "files")],
  ["rg", only(RG_FLAGS, always("reads", "searches", "files"))],
  ["jq", jq],
  ["cut tr rev paste fold column basename dirname realpath readlink", works],
  ["sort", only(SORT_FLAGS, works)],
  ["uniq", uniq],
  ["exit", exactly(/^\d+$/, quiet)],
  ["cd", cd],
  ["pwd echo true false : sleep whoami id uname which", quiet],
  ["printf", printf],
  ["test [ [[", test],
  ["set", set],
  ["date", date],
  ["read", exactly(/^(?:-r|(?!(?:path|fpath|cdpath|manpath)$)[a-z][a-z0-9_]*)$/, quiet)],
  ["printenv", always("reads", "reads", KEYS)],
  ["sed", sed],
  ["awk gawk mawk", awk],
  ["find", find],
  ["xargs", xargs],
  ["sh bash zsh dash", shell],
  ["python python3", python],
  ["timeout", wrapped(/^\d+[smh]?$/)],
  ["time nohup", wrapped(undefined)],
  ["mkdir touch", onFiles("changes", "creates")],
  ["cp", toPlace("copies")],
  ["mv", toPlace("moves")],
  ["ln", toPlace("links")],
  ["tee", onFiles("changes", "writes")],
  ["chmod chown", changesWho],
  ["rm rmdir unlink", onFiles("deletes", "deletes")],
  ["shred", shred],
  ["truncate", truncate],
  ["git", git],
  ["gh", gh],
  ["curl", curl],
  ["npm pnpm yarn bun", installs(/^(?:install|i|ci|add)$/)],
  ["pip pip3 apt apt-get brew", installs(/^install$/)],
];
const PROGRAMS = new Map(
  EVERY.flatMap(([all, program]) => all.split(" ").map((name) => [name, program])),
);

function actsOf(step: Step): readonly Act[] | undefined {
  const [first, ...args] = step.words;
  const written = step.writes.flatMap((target) =>
    target.loose && "/dev/tcp/".startsWith((target.before ?? "").slice(0, 9))
      ? [said("unknown", "writes to", "a place it doesn’t show plainly")]
      : about("changes", "writes", [target], "a file"),
  );
  if (first === undefined) return written;
  const program = !isPlain(first)
    ? undefined
    : PROGRAMS.get(first.text.replace(/^(?:\/usr)?\/bin\//, ""));
  const acts = program?.(args, step);
  if (acts) return [...written, ...acts];
  const more = args.findIndex(({ text, loose }) => loose || !/^[a-z][\w:-]{0,20}$/.test(text));
  const shown = [first, ...args.slice(0, Math.min(2, more < 0 ? args.length : more))];
  const what = /^python3?$/.test(first.text)
    ? "a Python script"
    : isPlain(first) && /^[\w./-]{1,40}$/.test(first.text)
      ? shown.map(({ text }) => text).join(" ")
      : "another program";
  return [...written, { kind: "unknown", says: "runs", what }];
}

const MOVES_FIRST = /^\s*cd\s+[^\s;&|]+\s*(?:$|&&)/;
const QUOTED = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/gs;
const firstCdHoldsForAll = (command: string) => {
  const rest = command.trim().replace(MOVES_FIRST, "");
  if (!MOVES_FIRST.test(command) || /`|\$\(|<</.test(rest)) return false;
  const joints = rest.replaceAll(QUOTED, "").replaceAll(/\d*>&\d|&>>?/g, "");
  return !/[;\n()#{}]|\|\||\|&|&(?!&)(?<!&&)/.test(joints);
};
const MOVES: Act = { kind: "quiet", says: "changes folder", folder: true, vague: true };

/** Everything a shell command does, or undefined where it can't be read for certain. */
export function actsIn(command: string): readonly Act[] | undefined {
  const steps = stepsOf(command);
  if (!steps) return undefined;
  const all = steps.map(actsOf);
  if (!all.every((acts) => acts !== undefined)) return undefined;
  const acts = all.flat();
  const moves = acts.filter(({ folder }) => folder).length;
  const certain = moves === 1 && (steps.length === 1 || firstCdHoldsForAll(command));
  return moves === 0 || certain ? acts : acts.map((act) => (act.folder ? MOVES : act));
}
