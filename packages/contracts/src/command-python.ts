type Token = { readonly kind: "name" | "text" | "other"; readonly value: string };

const ANY = "any";
const MODULES: Readonly<Record<string, ReadonlySet<string> | typeof ANY>> = {
  json: new Set(["load", "loads", "dump", "dumps", "JSONDecodeError"]),
  re: new Set(
    "search match fullmatch findall finditer sub subn split compile escape I IGNORECASE M MULTILINE S DOTALL X VERBOSE".split(
      " ",
    ),
  ),
  sys: new Set(["argv", "stdin", "stdout", "stderr", "exit", "maxsize"]),
  csv: new Set(["reader", "writer", "DictReader", "DictWriter", "QUOTE_ALL", "QUOTE_MINIMAL"]),
  collections: new Set(["Counter", "defaultdict", "OrderedDict", "deque", "namedtuple"]),
  datetime: new Set(["datetime", "date", "time", "timedelta", "timezone"]),
  functools: new Set(["reduce", "partial", "lru_cache"]),
  textwrap: new Set(["shorten", "wrap", "fill", "dedent", "indent"]),
  statistics: new Set(["mean", "median", "stdev"]),
  base64: new Set(["b64decode", "b64encode", "urlsafe_b64decode", "urlsafe_b64encode"]),
  html: new Set(["escape", "unescape"]),
  glob: new Set(["glob", "iglob"]),
  pprint: new Set(["pprint", "pformat"]),
  math: ANY,
  itertools: ANY,
};
const PATHS = new Set(
  "join exists basename dirname isfile isdir getsize getmtime expanduser abspath splitext relpath realpath".split(
    " ",
  ),
);
const OS = new Set(["listdir", "getcwd", "walk", "sep"]);
const NEVER = new Set(
  "eval exec execfile compile reload apply getattr setattr delattr globals locals vars breakpoint input help type super object class property classmethod staticmethod memoryview".split(
    " ",
  ),
);
const PARTS = new Set(
  [
    "strip lstrip rstrip split rsplit splitlines partition rpartition join replace startswith endswith lower upper title capitalize casefold swapcase find rfind index rindex count isdigit isalpha isalnum isspace isupper islower isnumeric isdecimal zfill ljust rjust center format encode decode expandtabs removeprefix removesuffix translate maketrans hex",
    "get items keys values setdefault update pop popitem append extend insert remove sort reverse copy clear add discard union intersection difference symmetric_difference issubset issuperset most_common elements total appendleft popleft move_to_end fromkeys",
    "read readline readlines write writelines close seek tell buffer flush name",
    "group groups groupdict start end span search match fullmatch findall finditer sub subn pattern string",
    "writerow writerows writeheader fieldnames line_num",
    "strftime strptime isoformat fromisoformat timestamp fromtimestamp utcnow now today date time weekday isoweekday isocalendar year month day hour minute second microsecond days seconds total_seconds astimezone",
    "msg pos lineno colno args errno strerror filename",
  ].flatMap((some) => some.split(" ")),
);
// oxlint-disable-next-line no-control-regex -- control characters are what it refuses
const UNREAD_SCRIPT = /[\0-\x08\x0b-\x1f\x7f]|^(?:[^\n]*\n)?\s*#[^\n]*coding[:=]/;
const READ_MODE = /^[rbtU]*$/;

const STRING = /^([rbuf]{0,2})("""|'''|"|')/i;

function tokensOf(script: string): Token[] | undefined {
  const tokens: Token[] = [];
  let at = 0;
  while (at < script.length) {
    const rest = script.slice(at);
    const space = /^(?:\s+|#[^\n]*|\\\n)/.exec(rest);
    if (space) {
      at += space[0].length;
      continue;
    }
    const string = STRING.exec(rest);
    if (string) {
      const [open, prefix = "", quote = ""] = string;
      let stop = open.length;
      while (stop < rest.length && !rest.startsWith(quote, stop)) {
        if (quote.length === 1 && rest[stop] === "\n") return undefined;
        stop += rest[stop] === "\\" ? 2 : 1;
      }
      if (stop >= rest.length) return undefined;
      const value = rest.slice(open.length, stop);
      if (/f/i.test(prefix)) {
        const inside = filledIn(value);
        if (!inside) return undefined;
        tokens.push(...inside);
      }
      tokens.push({ kind: "text", value });
      at += stop + quote.length;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(rest);
    if (name && /["']/.test(rest.charAt(name[0].length))) return undefined;
    if (name) tokens.push({ kind: "name", value: name[0] });
    else if (/^[^\x20-\x7e]/.test(rest)) return undefined;
    else {
      const whole = /^(?:\d+(?:\.\d*)?|\.\d+|\.\.\.)/.exec(rest);
      tokens.push({ kind: "other", value: whole?.[0] ?? rest.charAt(0) });
    }
    at += name?.[0].length ?? tokens.at(-1)!.value.length;
  }
  return tokens;
}

function filledIn(value: string): Token[] | undefined {
  const tokens: Token[] = [];
  const plain = value.replaceAll("{{", "").replaceAll("}}", "");
  if (/\\N\{/i.test(plain)) return undefined;
  const left = plain.replaceAll(/\{([^{}]*)\}/g, (_, code: string) => {
    const inside = tokensOf(code);
    tokens.push(...(inside ?? [{ kind: "name" as const, value: "eval" }]));
    return "";
  });
  return /[{}]/.test(left) || (tokens.length > 0 && plain !== value) ? undefined : tokens;
}

function importsOf(tokens: readonly Token[]) {
  const modules = new Set<string>();
  const used = new Set<number>();
  for (const [at, { kind, value }] of tokens.entries()) {
    if (kind !== "name" || (value !== "import" && value !== "from") || used.has(at)) continue;
    if (value === "from") {
      const from = tokens[at + 1]?.value ?? "";
      const known = Object.hasOwn(MODULES, from) ? MODULES[from] : undefined;
      if (!known || tokens[at + 2]?.value !== "import") return undefined;
      let next = at + 3;
      for (;;) {
        const name = tokens[next];
        if (name?.kind !== "name" || (known !== ANY && !known.has(name.value))) return undefined;
        if (tokens[next + 1]?.value === "as") return undefined;
        used.add(next);
        if (tokens[next + 1]?.value !== ",") break;
        next += 2;
      }
      used
        .add(at)
        .add(at + 1)
        .add(at + 2);
      continue;
    }
    let next = at + 1;
    for (;;) {
      const name = tokens[next];
      if (name?.kind !== "name") return undefined;
      if (name.value !== "os" && !Object.hasOwn(MODULES, name.value)) return undefined;
      if (tokens[next + 1]?.value === "as" || tokens[next + 1]?.value === ".") return undefined;
      modules.add(name.value);
      used.add(next);
      if (tokens[next + 1]?.value !== ",") break;
      next += 2;
    }
    used.add(at);
  }
  return { modules, used };
}

function opensToRead(tokens: readonly Token[], from: number): boolean {
  if (tokens[from]?.value !== "(") return false;
  let depth = 0;
  const parts: Token[][] = [[]];
  for (const token of tokens.slice(from)) {
    if (token.kind === "other" && "([{".includes(token.value)) depth += 1;
    if (token.kind === "other" && ")]}".includes(token.value)) depth -= 1;
    if (depth === 0) break;
    if (depth === 1 && token.kind === "other" && token.value === ",") parts.push([]);
    else parts.at(-1)!.push(token);
  }
  if (depth !== 0) return false;
  const [path = [], ...rest] = parts;
  if (path.slice(1).some(({ kind, value }) => kind === "other" && value === "*")) return false;
  return rest.every((part, index) => {
    if (part.length === 0) return true;
    const named = part[0]?.kind === "name" && part[1]?.value === "=";
    if (named && part[0]!.value !== "mode")
      return ["encoding", "errors", "newline", "buffering"].includes(part[0]!.value);
    if (!named && index > 0) return false;
    const mode = named ? part.slice(2) : part;
    return mode.length === 1 && mode[0]!.kind === "text" && READ_MODE.test(mode[0]!.value);
  });
}

/**
 * What a Python script does when every part of it is known only to read: whether it opens files,
 * and the texts in it. Undefined for any other script, and for any it can't be sure of.
 */
export function pythonReads(
  script: string,
): { readonly files: boolean; readonly texts: readonly string[] } | undefined {
  const tokens = UNREAD_SCRIPT.test(script) ? undefined : tokensOf(script);
  const imports = tokens && importsOf(tokens);
  if (!tokens || !imports) return undefined;
  let files = false;
  const known = new Set<number>();
  for (const [at, { kind, value }] of tokens.entries()) {
    if (kind !== "name" || imports.used.has(at) || known.has(at)) continue;
    if (value.includes("__") || NEVER.has(value)) return undefined;
    const before = tokens[at - 1];
    if (before?.kind === "other" && before.value === ".") {
      const owner = tokens[at - 2];
      const owned = owner?.kind === "other" ? /^(?:[)\]}]|\d+\.)$/.test(owner.value) : owner;
      if (!owned || !PARTS.has(value)) return undefined;
      continue;
    }
    if (value === "file" && tokens[at + 1]?.value !== "=") return undefined;
    if (value === "open") {
      if (!opensToRead(tokens, at + 1)) return undefined;
      files = true;
    }
    if (!imports.modules.has(value)) continue;
    const part = tokens[at + 2]?.value ?? "";
    if (tokens[at + 1]?.value !== ".") return undefined;
    if (value === "os") {
      if (
        part === "path"
          ? !(tokens[at + 3]?.value === "." && PATHS.has(tokens[at + 4]?.value ?? ""))
          : !OS.has(part)
      )
        return undefined;
      known.add(at + 2);
      if (part === "path") known.add(at + 4);
      files ||= OS.has(part);
      continue;
    }
    files ||= value === "glob";
    const parts = MODULES[value]!;
    if (parts === ANY ? part.includes("__") : !parts.has(part)) return undefined;
    known.add(at + 2);
  }
  return { files, texts: tokens.flatMap(({ kind, value }) => (kind === "text" ? [value] : [])) };
}
