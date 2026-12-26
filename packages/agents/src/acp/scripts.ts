const PYTHON = /^(\s*python3?(?:\s+-)?\s*<<\s*(['"])(\w+)\2[ \t]*)(?=\n)([\s\S]*?)(?=\n\3(?:\n|$))/;

const TOKEN =
  /#[^\n]*|(?<![a-z])([a-z]*)('''|""")((?:\\[\s\S]|(?!\2)[^\\])*)\2|(?<![a-z])([a-z]*)(['"])((?:\\[\s\S]|(?!\5)[^\\\n])*)\5|['"]|\bln\b/gi;

const SIMPLE_FIELDS = /^(?:[^{}]|\{\{|\}\}|\{(?!\{)[^{}'"#=\\\n]*\})*$/;

const MISREADABLE = /\r|\f|coding[:=]/;

const inFields = (token: string): string =>
  token.replace(/\{\{|\{[^:{}]*/g, (field) =>
    field === "{{" ? field : field.replace(/\bln\b/g, "name"),
  );

const isFormatted = (prefix: string) => /^(?:[ft]r?|r[ft])$/i.test(prefix);

const mayLink = (script: string): boolean => {
  const code = script.replace(/\\\n/g, " ");
  return (
    /\.\s*ln\b|\bln\s*\(|\bimport\s*\(/.test(code) ||
    code.split(/[\n;]/).some((line) => /\bimport\b/.test(line) && /\bln\b|\*/.test(line))
  );
};

/**
 * `command` without the places where a Python script it feeds to `python3` uses `ln` as a name of
 * its own (`for ln in lines`), which run nothing. Only the code of a quoted here-document that opens
 * the command counts, an f-string's fields included: `ln` in a string, which the script could hand
 * to a shell, or anywhere else in the command stays. As it stands when the script's strings can't
 * be told apart for certain, or when it calls `ln`, imports it or reads it off a module, as a package
 * that wraps shell commands would have it.
 */
export const besidePythonNames = (command: string): string => {
  const [opened, head = "", , , script = ""] = PYTHON.exec(command) ?? [];
  if (opened === undefined || MISREADABLE.test(script) || mayLink(script)) return command;
  let certain = true;
  const rest = script.replace(
    TOKEN,
    (
      token: string,
      longPrefix: string = "",
      _long: string | undefined,
      long: string = "",
      prefix: string = "",
      _quote: string | undefined,
      short: string = "",
    ) => {
      if (token === "ln") return "name";
      if (token === "'" || token === '"') certain = false;
      if (!isFormatted(longPrefix + prefix)) return token;
      if (!SIMPLE_FIELDS.test(long + short)) certain = false;
      return inFields(token);
    },
  );
  return certain ? head + rest + command.slice(opened.length) : command;
};

const NODE =
  /^\s*node(?:\s+--[\w-]+(?:=\w+)?)*\s+(?:-e|-p|-pe|--eval|--print)\s+'(?:[^']|'\\'')*'\s*$/;

const REACHES_OUT =
  /child_process|\bfs\b|glob|require|import|process(?!\.(?:argv|cwd|exit|stderr|stdout)\b)|(?<!\s--)\beval\b|\b(?:vm|repl|inspector)\b|Function|constructor|\bmodule[.[]|\bthis\b|Reflect|Worker|spawn|exec(?:File|Sync)/;

const ANY_NAME =
  /(?<![^\s;&|()<>'"`=\\/])(?:[*?]|\[(?![!^])(?=[^[\]]*a-z)[^[\]]*\])+(?![^\s;&|()<>'"`=\\/])/gi;

/**
 * `command` with each regular expression of a script it hands to `node -e` that takes any letter
 * (`[a-z0-9]*`) as a plain `*`, so none is read as a wildcard for a folder. Only where the script is
 * the whole command, in single quotes, and only computes and prints: it names no file system, module,
 * other process or `glob`, so nothing in it could expand a wildcard.
 */
export const besideNodePatterns = (command: string): string =>
  NODE.test(command) && !REACHES_OUT.test(command) ? command.replace(ANY_NAME, "*") : command;
