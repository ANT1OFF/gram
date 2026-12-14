import type { WhatsNewItem } from "../index";

export default {
  title: "Fewer redraws in busy workspaces",
  body: "While workers stream replies in the background, Gram skips unnecessary updates to the sidebar, Board and Inbox.",
} satisfies WhatsNewItem;
