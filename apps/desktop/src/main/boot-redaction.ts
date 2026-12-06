const BOOT_PARAM = /([?&]boot=)[^&\s"'<>]+/gu;

/** `text` with every boot token replaced, so a log line never carries the session. */
export const redactBoot = (text: string): string => text.replaceAll(BOOT_PARAM, "$1[redacted]");

/**
 * Redacts boot tokens from everything written to `stream`. Electron writes a page's URL to stderr
 * whenever a load fails, and a boot URL carries the launch's token; this keeps it out of a log,
 * a terminal or the journal.
 */
export function installBootRedaction(stream: NodeJS.WriteStream): void {
  const write = stream.write.bind(stream);
  const redacting = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- write's overloads take (chunk, encoding?, callback?); the rest are passed on unchanged
    return write(redactBoot(text), ...(rest as [BufferEncoding | undefined]));
  };
  stream.write = redacting;
}
