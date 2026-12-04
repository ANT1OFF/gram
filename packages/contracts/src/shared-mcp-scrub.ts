import type { SessionMcpServer } from "./session-mcp.ts";

const escapedForRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The shortest value replaced wherever it appears. A shorter one, or a number or a JSON literal
 * (`READ_ONLY=true`, `MAX_RESULTS=10`, `LOG_LEVEL=info`), is an ordinary word that text is full of,
 * so it is replaced only after its own variable's `NAME=` or `NAME:`.
 */
export const SCRUBBED_VALUE_MIN_LENGTH = 8;

/** Whether `value` is replaced wherever it appears, not only after its variable's name. */
export const scrubbedAnywhere = (value: string): boolean =>
  value.length >= SCRUBBED_VALUE_MIN_LENGTH &&
  !/^(?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)$/i.test(value);

/**
 * Text with every value `servers` were given (a stdio server's env, a proxied one's session token)
 * replaced by `<its server's name>`: one long enough to be a secret (`scrubbedAnywhere`) wherever
 * it appears, as given, as JSON and a URL escape it; any value after its variable's `NAME=` or
 * `NAME:`. An error that echoes a server's own config or stderr then puts no value in an event, a
 * log or the UI. Not caught: a value re-encoded otherwise (base64, hex, upper case) or cut short.
 */
export const sharedValueScrubber = (
  servers: ReadonlyArray<SessionMcpServer> | undefined,
): ((text: string) => string) => {
  const forms = (servers ?? [])
    .flatMap((server) =>
      Object.values((server.type === "stdio" ? server.env : server.headers) ?? {})
        .filter(scrubbedAnywhere)
        .flatMap((value) =>
          [...new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)])].map(
            (form) => [form, `<${server.name}>`] as const,
          ),
        ),
    )
    .toSorted((a, b) => b[0].length - a[0].length);
  const named = (servers ?? []).flatMap((server) =>
    Object.keys((server.type === "stdio" ? server.env : undefined) ?? {}).map(
      (name) =>
        [
          new RegExp(
            `\\b(${escapedForRegExp(name)})(\\\\?"?\\s*[=:]\\s*\\\\?"?)[^\\s"'\\\\,;}]+`,
            "g",
          ),
          `$1$2<${server.name}>`,
        ] as const,
    ),
  );
  if (forms.length === 0 && named.length === 0) return (text) => text;
  return (text) =>
    named.reduce(
      (said, [pattern, replacement]) => said.replace(pattern, replacement),
      forms.reduce((said, [form, name]) => said.replaceAll(form, name), text),
    );
};
