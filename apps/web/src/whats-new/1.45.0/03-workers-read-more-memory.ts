import type { WhatsNewItem } from "../index";

export default {
  title: "Workers can read more of the workspace's memory",
  body: "Memory notes without headings, notes with ordinary typography such as accents, curly quotes or emoji, and notes that mention a key in passing are no longer withheld from workers. When a note does hold something that looks like a credential, workers lose only the lines around it.",
} satisfies WhatsNewItem;
