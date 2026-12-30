/** The last `most` characters. */
export const keepEnd = (text: string, most: number) =>
  text.length <= most ? text : text.slice(text.length - most);

/** `path` as the device takes it, inside the lent folder; undefined when it points outside. */
export const relativePath = (path: string | undefined): string | undefined => {
  const trimmed = (path ?? "").trim();
  if (trimmed === "" || trimmed === ".") return "";
  if (trimmed.startsWith("/") || trimmed.startsWith("~") || /^[A-Za-z]:/.test(trimmed))
    return undefined;
  const names = trimmed.split(/[/\\]+/).filter((name) => name !== "" && name !== ".");
  return names.includes("..") ? undefined : names.join("/");
};

/** A file's bytes as text, when they are text: a read cut mid-character keeps what came whole. */
export const fileText = (bytes: Uint8Array, truncated: boolean): string | undefined => {
  if (bytes.includes(0)) return undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for (let cut = 0; cut <= (truncated ? 3 : 0) && cut <= bytes.length; cut++) {
    try {
      return decoder.decode(bytes.subarray(0, bytes.length - cut));
    } catch {
      continue;
    }
  }
  return undefined;
};
