import type { SessionMcpServer } from "./session-mcp.ts";

const escapedForRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Text with every value `servers` were given (a stdio server's env, a proxied one's session token)
 * replaced by `<its server's name>`: as given, as JSON and a URL escape it, and after any
 * `NAME=` or `NAME:` of a variable it was given under, so an error that echoes a server's own
 * config or stderr never puts a value in an event, a log or the UI.
 */
export const sharedValueScrubber = (
  servers: ReadonlyArray<SessionMcpServer> | undefined,
): ((text: string) => string) => {
  const forms = (servers ?? [])
    .flatMap((server) =>
      Object.values((server.type === "stdio" ? server.env : undefined) ?? {})
        .filter((value) => value.length > 1)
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
