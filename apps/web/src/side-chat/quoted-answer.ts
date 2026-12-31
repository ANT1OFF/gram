import { quoteLabel } from "@/stores/text-notes";

/** An answer as a message to the thread carries it: quoted, under the question it answers. */
export const quotedAnswer = (question: string | undefined, answer: string): string => {
  const asked = question === undefined ? "" : ` “${quoteLabel(question, 160)}”`;
  const lines = answer.trim().split("\n");
  return `From a side question${asked}:\n\n${lines.map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n`;
};
