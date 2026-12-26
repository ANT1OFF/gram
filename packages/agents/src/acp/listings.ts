interface Stage {
  readonly words: ReadonlyArray<string>;
  readonly start: number;
  readonly end: number;
}

const WORD = /(?:[\w./@%+,:=~*?[\]^-]|\$HOME(?!\w)|\\[()]|'[^']*'|"(?:[^"$`\\!]|\$HOME(?!\w))*")+/y;

const QUIET = /(?:2>&1|[12]?>>? *\/dev\/null)(?![^\s;&|])/y;

const ENDS = /;|&&|\|\||\n/y;

const GAP = /[ \t]+/y;

const readAt = (pattern: RegExp, line: string, at: number): string | undefined => {
  pattern.lastIndex = at;
  return pattern.exec(line)?.[0];
};

const stagesOf = (line: string): ReadonlyArray<Stage> | undefined => {
  const stages: Array<Stage> = [];
  let words: Array<string> = [];
  let start = 0;
  let end = 0;
  let piped = false;
  const endStage = (intoPipe: boolean): boolean => {
    if (words.length === 0 && (piped || intoPipe)) return false;
    if (words.length > 0) stages.push({ words, start, end });
    words = [];
    piped = intoPipe;
    return true;
  };
  let at = 0;
  while (at < line.length) {
    const passed = readAt(GAP, line, at) ?? readAt(QUIET, line, at);
    if (passed !== undefined) {
      at += passed.length;
      continue;
    }
    const ending = readAt(ENDS, line, at) ?? (line[at] === "|" ? "|" : undefined);
    if (ending !== undefined) {
      if (!endStage(ending === "|")) return undefined;
      at += ending.length;
      continue;
    }
    const word = readAt(WORD, line, at);
    if (word === undefined) return undefined;
    if (words.length === 0) start = at;
    at += word.length;
    end = at;
    words.push(word);
  }
  return endStage(false) ? stages : undefined;
};

const FIND_OPTIONS =
  /^-(?:[HLPao]|and|or|not|i?name|i?path|type|size|empty|maxdepth|mindepth|mtime|mmin|prune|print|ls|xdev)$/;

const isPlainFindWord = (word: string): boolean => {
  const said = word.replace(/^(?:''|"")+/, "");
  return said.startsWith("-") ? FIND_OPTIONS.test(said) : !/^(?:['"]-|[*?[])/.test(said);
};

const anything = () => true;

const HARMLESS: Readonly<Record<string, (args: ReadonlyArray<string>) => boolean>> = {
  cat: anything,
  command: ([option]) => option === "-v",
  echo: anything,
  false: anything,
  find: (args) => args.every(isPlainFindWord),
  grep: anything,
  head: anything,
  ls: anything,
  pwd: anything,
  sort: (args) => args.every((arg) => /^-[bdfghinruV]+$/.test(arg)),
  tail: anything,
  true: anything,
  uniq: (args) => args.every((arg) => /^-[cdiu]+$/.test(arg)),
  wc: (args) => args.every((arg) => /^-[clmw]+$/.test(arg)),
};

const isHarmless = ({ words: [head = "", ...args] }: Stage): boolean =>
  Object.hasOwn(HARMLESS, head) && HARMLESS[head]!(args);

/**
 * `command` without its commands that only list names (`ls`, a plain `find`), whose folders are
 * then none that the line changes or reads a file of. As it stands unless everything in the line is
 * known to do no more than print (`HARMLESS`), with no substitution, no variable but `$HOME`, and
 * nothing written to a file: any other command could use the names, or change what `ls` runs.
 */
export const besideListings = (command: string): string => {
  const stages = stagesOf(command);
  if (stages === undefined || !stages.every(isHarmless)) return command;
  return stages
    .filter(({ words: [head] }) => head === "ls" || head === "find")
    .reduceRight((line, { start, end }) => line.slice(0, start) + "ls" + line.slice(end), command);
};
