import type { WhatsNewItem } from "../index";

export default {
  title: "Messages you send mid-turn are kept",
  body: "Gram now saves a message before steering it into a running turn, and queues it for the turn's end if the agent refuses it. If the agent never confirms it, the chat keeps it, marked “May not have reached the agent”.",
} satisfies WhatsNewItem;
