import { isCompanionCommand, type CompanionCommand } from "@gram/contracts/desktop-bridge";

/**
 * The companion process and the app talk in JSON lines over the child's stdin and stdout. The boot
 * URL, which signs the companion in, only ever travels this pipe: never argv, the environment or a
 * log, where other processes could read it. The companion asks for it (`signIn`) once it is ready
 * to load it, since its token is good once and briefly; the app sends a new one after the server
 * restarts.
 */
/** A change to the companion's setup on its way across; each side reads it with `readSetupEntry`. */
export interface CarriedSetup {
  readonly type: "setup";
  readonly key: string;
  readonly value: string;
}

export type ToCompanion =
  | { readonly type: "boot"; readonly url: string; readonly storePath: string }
  | { readonly type: "show" }
  | { readonly type: "close" }
  | { readonly type: "command"; readonly command: CompanionCommand }
  | CarriedSetup;

export type FromCompanion =
  | { readonly type: "signIn" }
  | { readonly type: "opened" }
  | { readonly type: "closed" }
  | { readonly type: "showApp"; readonly threadId?: string }
  | { readonly type: "openLink"; readonly url: string }
  | { readonly type: "quitApp" }
  | CarriedSetup;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const record = (line: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const setupOf = (value: Record<string, unknown>): CarriedSetup | undefined =>
  typeof value["key"] === "string" && typeof value["value"] === "string"
    ? { type: "setup", key: value["key"], value: value["value"] }
    : undefined;

/** A line the app sent the companion, or `undefined` for anything else. */
export function readToCompanion(line: string): ToCompanion | undefined {
  const value = record(line);
  if (value === undefined) return undefined;
  if (value["type"] === "show" || value["type"] === "close") return { type: value["type"] };
  if (value["type"] === "setup") return setupOf(value);
  if (value["type"] === "command")
    return isCompanionCommand(value["command"])
      ? { type: "command", command: value["command"] }
      : undefined;
  if (
    value["type"] === "boot" &&
    typeof value["url"] === "string" &&
    typeof value["storePath"] === "string"
  ) {
    let url: URL;
    try {
      url = new URL(value["url"]);
    } catch {
      return undefined;
    }
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
      return undefined;
    return { type: "boot", url: value["url"], storePath: value["storePath"] };
  }
  return undefined;
}

/** A line the companion sent the app, or `undefined` for anything else. */
export function readFromCompanion(line: string): FromCompanion | undefined {
  const value = record(line);
  if (value === undefined) return undefined;
  switch (value["type"]) {
    case "signIn":
    case "opened":
    case "closed":
    case "quitApp":
      return { type: value["type"] };
    case "showApp":
      return typeof value["threadId"] === "string"
        ? { type: "showApp", threadId: value["threadId"] }
        : { type: "showApp" };
    case "openLink":
      return typeof value["url"] === "string" ? { type: "openLink", url: value["url"] } : undefined;
    case "setup":
      return setupOf(value);
    default:
      return undefined;
  }
}

/** Splits a stream into lines, handing each whole one on. */
export function lines(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let rest = "";
  return (chunk) => {
    rest += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let at = rest.indexOf("\n");
    while (at !== -1) {
      const line = rest.slice(0, at).trim();
      rest = rest.slice(at + 1);
      if (line !== "") onLine(line);
      at = rest.indexOf("\n");
    }
  };
}
