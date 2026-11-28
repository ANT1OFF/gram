import { redactText } from "../logging/redact.ts";

/** Another party's text on one line, for a digest or a note: redacted, defused and clipped at 80. */
export const workText = (text: string): string => {
  const line = redactText(text)
    .replaceAll(/\s+/g, " ")
    .trim()
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .replaceAll("`", "'")
    .replaceAll("“", '"')
    .replaceAll("”", '"');
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};
