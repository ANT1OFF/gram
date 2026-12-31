// Canonical known text signatures shared by source, documentation and pull request text checks.
import { hash } from "node:crypto";

export const forbiddenReference = new RegExp(
  ["nb(?:im)", "nb\\.im", "norges-bank\\.no", "jfrog-token-rotation", "aiusage"].join("|"),
  "i",
);
// The project's former names. Split so this definition does not match itself.
export const formerName = new RegExp(
  [
    ["switch", "board"],
    ["cc.?man", "ager"],
    ["claude.?(?:code.?)?man", "ager"],
    ["\\bcc", "m\\b"],
  ]
    .map((parts) => parts.join(""))
    .join("|"),
  "i",
);
// Private keys and GitHub and AWS tokens.
export const tokenCredential =
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16})\b/;

// `?boot=`, `&boot=` and their percent-, HTML- and JSON-escaped forms, in any case.
const BOOT_KEY = /(?:[?&]|%3f|%26|&amp;|\\u0026|\\u003f)boot(?:=|%3d|\\u003d)/gi;
const HEX = /[0-9A-Fa-f]/;
// One hard wrap inside the token: a line break, a shell `\`, then indentation or a quote mark.
const WRAP = /^\\?\r?\n[ \t>]*/;

/**
 * A boot URL with its launch token (`makeLaunchToken`: 32 random bytes as 64 hex digits), which
 * grants API access, also when a terminal copy wrapped the token once. Write `?boot=<token>` or
 * `?boot=…` instead. Index of its key, or -1.
 */
export const bootUrl = {
  indexIn: (content) => {
    for (const key of content.matchAll(BOOT_KEY)) {
      let at = key.index + key[0].length;
      let digits = 0;
      let wrapped = false;
      while (at < content.length && digits <= 64) {
        if (HEX.test(content[at])) {
          digits += 1;
          at += 1;
          continue;
        }
        const wrap = !wrapped && digits > 0 ? WRAP.exec(content.slice(at, at + 80)) : null;
        if (!wrap) break;
        wrapped = true;
        at += wrap[0].length;
      }
      if (digits === 64 && !/[0-9A-Za-z]/.test(content[at] ?? "")) return key.index;
    }
    return -1;
  },
  test: (content) => bootUrl.indexIn(content) !== -1,
};

/** Any credential this repository checks for: a token or key, or a boot URL with its token. */
export const embeddedCredential = {
  indexIn: (content) => {
    const token = tokenCredential.exec(content)?.index ?? -1;
    const boot = bootUrl.indexIn(content);
    return token === -1 ? boot : boot === -1 ? token : Math.min(token, boot);
  },
  test: (content) => embeddedCredential.indexIn(content) !== -1,
};

export const sha256 = (word) => hash("sha256", word, "hex");
/**
 * Names matched by the SHA-256 of the lowercased word, so the list doesn't spell them. Text is
 * split into words on anything but a-z and 0-9: a name matches in `name#12`, `name's` or
 * `name-cells`, not inside `nameclient`.
 */
export const hashedNames = (hashes) => {
  const known = new Set(hashes);
  const indexIn = (content) => {
    // Repeated identifiers and keywords dominate source files. Remember only
    // exact misses for this text and bound the set even for generated files.
    const misses = new Set();
    for (const word of content.toLowerCase().matchAll(/[a-z0-9]+/g)) {
      if (misses.has(word[0])) continue;
      if (known.has(sha256(word[0]))) return word.index;
      if (misses.size < 8192) misses.add(word[0]);
    }
    return -1;
  };
  return { indexIn, test: (content) => indexIn(content) !== -1 };
};
// Private product and host names. To add one, hash it lowercased
// (`printf %s word | shasum -a 256`) and add the hex here, never the word.
export const privateName = hashedNames([
  "435d3b989fdc6f2d94d1c3be1ea2cc131b007de4f635396cece0095ead93e808",
]);

// The public repository. Its owner's other repositories are private, so a public pull request
// or commit never refers to them: link one way, from the private side to this one.
export const PUBLIC_REPOSITORY = "ANT1OFF/gram";
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `<owner>/<repo>` for any of the repository owner's repositories other than this one. */
export const siblingRepositoryReference = (repository = PUBLIC_REPOSITORY) => {
  const [owner, name] = repository.split("/");
  return new RegExp(
    `(?<![\\w.-])${escape(owner)}/(?!${escape(name)}(?:\\.git)?(?![\\w.-]*\\w))[\\w.-]*\\w`,
    "i",
  );
};

const indexIn = (rule, content) =>
  rule instanceof RegExp ? (rule.exec(content)?.index ?? -1) : rule.indexIn(content);
const lineAt = (content, index) => content.slice(0, index).split("\n").length;
const CREDENTIAL = "possible embedded credential";
const fileRules = (names) => [
  [forbiddenReference, "internal organization reference"],
  [names, "private product or host name"],
  [embeddedCredential, CREDENTIAL],
];

// Report locations/types only; never print matching identifiers or credential-like values.
export const textBoundaryIssues = (content, names = privateName) =>
  fileRules(names).flatMap(([rule, message]) => {
    const index = indexIn(rule, content);
    return index === -1 ? [] : [{ line: lineAt(content, index), message }];
  });

/**
 * Every line of text GitHub publishes for this repository (a pull request's title or body, a
 * commit message) that breaks a boundary: the file rules, plus a reference to another of the
 * owner's repositories. Locations and rule names only, never the matching text.
 */
export const publicTextIssues = (
  text,
  { repository = PUBLIC_REPOSITORY, names = privateName } = {},
) => {
  const rules = [
    ...fileRules(names),
    [siblingRepositoryReference(repository), "reference to a private repository"],
  ];
  const issues = text
    .split("\n")
    .flatMap((line, index) =>
      rules.flatMap(([rule, message]) =>
        indexIn(rule, line) === -1 ? [] : [{ line: index + 1, message }],
      ),
    );
  // A boot token wrapped across two lines is on neither line whole.
  const wrapped = bootUrl.indexIn(text);
  const line = wrapped === -1 ? 0 : lineAt(text, wrapped);
  if (wrapped === -1 || issues.some((issue) => issue.line === line && issue.message === CREDENTIAL))
    return issues;
  return [...issues, { line, message: CREDENTIAL }].toSorted((a, b) => a.line - b.line);
};
