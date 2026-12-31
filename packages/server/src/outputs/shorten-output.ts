const LONGEST = 400;
const KEPT = 300;
const BLOB_KEYS: ReadonlySet<string> = new Set(["data", "base64", "imageUrl"]);
const BLOB = /^(?:data:[^,]{1,100},)?[A-Za-z0-9+/=_-]+$/;
const LEFT_WHOLE = /^(?:mcp__gram|(?:AskUserQuestion|Task|Agent|Workflow|codex_agent)$)/i;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isBlob = (key: string, value: unknown): boolean =>
  BLOB_KEYS.has(key) &&
  typeof value === "string" &&
  value.length > LONGEST &&
  BLOB.test(value.slice(0, LONGEST));

/**
 * A tool's answer with every long text cut to how it ended, in the shape it had, so that whoever
 * reads an exit code or a list of files from it still does. Inline image bytes go. Cutting what is
 * cut already changes nothing.
 */
export const shortenedOutput = (said: unknown): unknown => {
  if (typeof said === "string") {
    if (said.length <= LONGEST) return said;
    return `[Older output removed. It ended:] ${said.slice(-KEPT).replace(/^[\uDC00-\uDFFF]/, "")}`;
  }
  if (Array.isArray(said)) return said.map(shortenedOutput);
  if (!isRecord(said)) return said;
  return Object.fromEntries(
    Object.entries(said)
      .filter(([key, value]) => !isBlob(key, value))
      .map(([key, value]) => [key, shortenedOutput(value)]),
  );
};

const toolOf = (part: Readonly<Record<string, unknown>>): string | undefined => {
  const { type, toolName } = part;
  if (typeof type !== "string") return undefined;
  if (type === "dynamic-tool") return typeof toolName === "string" ? toolName : "";
  return type.startsWith("tool-") ? type.slice("tool-".length) : undefined;
};

/**
 * A stored message with its tools' answers shortened, or `undefined` when nothing in it is to be.
 * What Gram's own tools, questions and subagents answered stays: cards and reports are drawn from it.
 */
export const shortenedMessage = (stored: string): string | undefined => {
  let message: unknown;
  try {
    message = JSON.parse(stored);
  } catch {
    return undefined;
  }
  if (!isRecord(message) || !Array.isArray(message["parts"])) return undefined;
  const parts = message["parts"].map((part: unknown) => {
    if (!isRecord(part)) return part;
    const tool = toolOf(part);
    if (tool === undefined || LEFT_WHOLE.test(tool)) return part;
    return {
      ...part,
      ...("output" in part ? { output: shortenedOutput(part["output"]) } : {}),
      ...("errorText" in part ? { errorText: shortenedOutput(part["errorText"]) } : {}),
    };
  });
  const shortened = JSON.stringify({ ...message, parts });
  return shortened === JSON.stringify(message) ? undefined : shortened;
};
