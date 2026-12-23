/**
 * One word of a command. `loose`: the shell fills some of it in, so what it says is not known.
 * `before` is what stands in front of the first part that is filled in, `splits` says that the shell
 * can make several words of it, or none, and `bare` is how much of it is written without quotes.
 */
export interface Word {
  readonly text: string;
  readonly loose: boolean;
  readonly before?: string;
  readonly splits?: true;
  readonly bare?: number;
}

/** One program a command starts: its words, the files its output goes to, and what is fed to it. */
export interface Step {
  readonly words: readonly Word[];
  readonly writes: readonly Word[];
  readonly fed?: Word;
}
interface Draft {
  words: Word[];
  writes: Word[];
  fed?: Word;
  input?: true;
}

const HARMLESS_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr"]);
const KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "while",
  "until",
  "do",
  "done",
  "!",
  "{",
  "}",
]);
const SUBSCRIPT = /^\$(?:\\\n|[^\s"'[])*\[/;
const UNREAD_TEXT = /`|\$[^\s"'[]*\[|\$(?!\{[A-Za-z_]\w*\}|\w|[\s.,;:%)/]|$)/;
const NO_PATTERN = new Set(["{", "{}", "[", "[["]);
const PLAIN_NAME = /^(?!(?:path|fpath|cdpath|manpath|module_path)=|\w*_proxy=)[a-z_][a-z0-9_]*=/;

const isBare = (word: Word | undefined, text: string) =>
  word !== undefined && !word.loose && word.text === text && word.bare === text.length;
const setsName = ({ text, bare = 0 }: Word) =>
  (PLAIN_NAME.exec(text)?.[0].length ?? Infinity) <= bare;

const QUOTED = /\\.|'[^']*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gs;
const endsEarlyOnMacs = (text: string, after: string) => {
  const open = text.replaceAll(QUOTED, " ");
  if (/(?:^|\s)#/.test(text) && /[)'"`]/.test(text)) return true;
  if (/\$[{[]/.test(text) && text.includes(")")) return true;
  if (["'", '"', "`"].some((quote) => open.includes(quote) && after.includes(quote))) return true;
  let depth = 0;
  for (const char of open) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (depth < 0) return true;
  }
  return depth !== 0;
};

class Unread extends Error {}

class Reader {
  private at = 0;
  private inside = 0;
  private readonly waiting: { end: string; tabs: boolean; plain: boolean; of: Draft }[] = [];
  readonly steps: Step[] = [];

  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  read(): readonly Step[] {
    this.list();
    if (this.at < this.text.length || this.waiting.length > 0) throw new Unread();
    return this.steps;
  }

  private peek(ahead = 0) {
    return this.text.charAt(this.at + ahead);
  }

  private list(close?: ")") {
    let step: Draft = { words: [], writes: [] };
    const finish = () => {
      let { words } = step;
      while (words[0] && KEYWORDS.has(words[0].text) && isBare(words[0], words[0].text))
        words = words.slice(1);
      if (words.some((word) => isBare(word, "{") || isBare(word, "}"))) throw new Unread();
      if (isBare(words[0], "for")) {
        if (!isBare(words[2], "in") || !PLAIN_NAME.test(`${words[1]?.text}=`)) throw new Unread();
        words = [];
      }
      while (words[0] && setsName(words[0])) words = words.slice(1);
      step.words = words;
      if (words.length > 0 || step.writes.length > 0) this.steps.push(step);
      step = { words: [], writes: [] };
    };
    for (;;) {
      const char = this.peek();
      if (char === "") {
        if (close !== undefined) throw new Unread();
        return finish();
      }
      if (char === close) {
        this.at += 1;
        return finish();
      }
      if (char === " " || char === "\t") this.at += 1;
      else if (char === "\\" && this.peek(1) === "\n") this.joined();
      else if (char === "\n") {
        this.at += 1;
        this.bodies();
        finish();
      } else if (char === "#") {
        if (this.inside > 0) throw new Unread();
        while (this.peek() !== "" && this.peek() !== "\n") this.at += 1;
      } else if (char === ";" || char === "|" || (char === "&" && this.peek(1) !== ">")) {
        this.at += 1;
        if (this.peek() === char && char !== ";") this.at += 1;
        finish();
      } else if (char === "(") {
        if (step.words.length > 0 || this.peek(1) === "(") throw new Unread();
        this.at += 1;
        this.list(")");
      } else if (char === "<" || char === ">" || char === "&" || /^\d+[<>]/.test(this.rest())) {
        const target = this.redirect(step);
        if (target) step.writes.push(target);
      } else step.words.push(this.word());
    }
  }

  private joined() {
    if ("$<>(".includes(this.peek(-1) || " ")) throw new Unread();
    this.at += 2;
  }

  private rest() {
    return this.text.slice(this.at, this.at + 4);
  }

  private redirect(step: Draft): Word | undefined {
    const operator = /^(?:\d*(?:<<<|<<-?|<|>>|>\||>&|>)|&>>?)/.exec(
      this.text.slice(this.at, this.at + 8),
    )?.[0];
    if (operator === undefined) throw new Unread();
    this.at += operator.length;
    if (this.peek() === "(") throw new Unread();
    while (this.peek() === " " || this.peek() === "\t") this.at += 1;
    const kind = operator.replace(/^\d+/, "");
    if (kind.startsWith("<")) {
      if (kind !== operator || step.input) throw new Unread();
      step.input = true;
    }
    const raw = this.at;
    const target = this.word();
    if (kind.startsWith("<<") && kind !== "<<<") {
      if (target.loose) throw new Unread();
      this.waiting.push({
        end: target.text,
        tabs: kind === "<<-",
        plain: /['"\\]/.test(this.text.slice(raw, this.at).replaceAll("\\\n", "")),
        of: step,
      });
      return undefined;
    }
    if (kind === "<<<") step.fed = target;
    if (kind.startsWith("<")) {
      if (!target.loose && !target.text.startsWith("/dev/")) return undefined;
      if (kind === "<<<" || target.text === "/dev/null") return undefined;
      throw new Unread();
    }
    if (kind === ">&" && /^\d$/.test(target.text)) return undefined;
    if (!target.loose && HARMLESS_TARGETS.has(target.text)) return undefined;
    if (target.text.startsWith("/dev/")) throw new Unread();
    return target;
  }

  private bodies() {
    for (const { end, tabs, plain, of } of this.waiting.splice(0)) {
      const lines: string[] = [];
      for (;;) {
        if (this.at >= this.text.length) throw new Unread();
        const stop = this.text.indexOf("\n", this.at);
        const raw = this.text.slice(this.at, stop < 0 ? undefined : stop);
        this.at = stop < 0 ? this.text.length : stop + 1;
        const line = tabs ? raw.replace(/^\t+/, "") : raw;
        if (line === end) break;
        if (line.startsWith(end)) throw new Unread();
        lines.push(line);
      }
      const text = lines.join("\n");
      if (this.inside > 0 && endsEarlyOnMacs(text, this.text.slice(this.at))) throw new Unread();
      if (!plain && (/\\(?:\n|$)/.test(text) || UNREAD_TEXT.test(text.replaceAll(/\\./g, " "))))
        throw new Unread();
      of.fed = { text, loose: !plain && /[$\\]/.test(text) };
    }
  }

  private word(): Word {
    let text = "";
    let before: string | undefined;
    let pattern = false;
    let splits = false;
    let bare: number | undefined;
    const from = this.at;
    for (;;) {
      const char = this.peek();
      if (char === "" || " \t\n;|&<>)".includes(char)) break;
      if (char === "`" || char === "(") throw new Unread();
      if ("'\"$".includes(char) || (char === "\\" && this.peek(1) !== "\n")) bare ??= text.length;
      if (char === "'") {
        const stop = this.text.indexOf("'", this.at + 1);
        if (stop < 0) throw new Unread();
        text += this.text.slice(this.at + 1, stop);
        this.at = stop + 1;
      } else if (char === '"') {
        this.at += 1;
        const inside = this.quoted();
        if (inside.loose) before ??= text + (inside.before ?? "");
        if (inside.splits) splits = true;
        text += inside.text;
      } else if (char === "\\") {
        if (this.peek(1) === "\n") this.joined();
        else {
          text += this.peek(1);
          this.at += 2;
        }
      } else if (char === "$") {
        this.expansion();
        before ??= text;
        splits = true;
      } else {
        if ("*?[{".includes(char)) {
          if (text === "" || text.startsWith("-") || char === "{") pattern = true;
          splits = true;
        }
        text += char;
        this.at += 1;
      }
    }
    if (this.at === from) throw new Unread();
    bare ??= text.length;
    if (before !== undefined) return { text, loose: true, before, bare, ...(splits && { splits }) };
    if (NO_PATTERN.has(text)) return { text, loose: false, bare };
    return { text, loose: pattern, bare, ...(splits && { splits }) };
  }

  private quoted(): Word {
    let text = "";
    let before: string | undefined;
    let splits = false;
    for (;;) {
      const char = this.peek();
      if (char === "") throw new Unread();
      if (char === '"') {
        this.at += 1;
        if (before === undefined) return { text, loose: false };
        return { text, loose: true, before, ...(splits && { splits }) };
      }
      if (char === "\\") {
        const next = this.peek(1);
        if (next === "\n") this.joined();
        else {
          text += '$`"\\'.includes(next) ? next : `\\${next}`;
          this.at += 2;
        }
      } else if (char === "`") throw new Unread();
      else if (char === "$" && !/^[\s"'.,;:%)/|\\]?$/.test(this.peek(1))) {
        if (this.peek(1) === "@") splits = true;
        this.expansion();
        before ??= text;
      } else {
        text += char;
        this.at += 1;
      }
    }
  }

  private expansion() {
    const from = this.at;
    this.at += 1;
    if (this.text.startsWith("((", this.at)) throw new Unread();
    if (this.peek() === "(") {
      this.at += 1;
      if (this.waiting.length > 0) throw new Unread();
      this.inside += 1;
      this.list(")");
      this.inside -= 1;
      if (this.waiting.length > 0) throw new Unread();
      return;
    }
    const name = /^(?:\{[A-Za-z0-9_#]+\}|[A-Za-z_][A-Za-z0-9_]*|[\d?#$!@*-])/.exec(
      this.text.slice(this.at, this.at + 200),
    )?.[0];
    if (name === undefined) throw new Unread();
    this.at += name.length;
    if (SUBSCRIPT.test(this.text.slice(from)) || this.rest().startsWith("\\\n")) throw new Unread();
  }
}

/** The programs a shell command starts, or undefined where any of it can't be read for certain. */
export function stepsOf(command: string): readonly Step[] | undefined {
  try {
    return new Reader(command).read();
  } catch {
    return undefined;
  }
}
