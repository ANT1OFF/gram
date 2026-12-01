import type { WhatsNewItem } from "../index";

export default {
  title: "Waiting workers are compacted too",
  body: "A large worker that is idle while it waits on a wake or monitor is now compacted just before its prompt cache expires, so its next turn starts cheaper; one with nothing armed to bring it back is left alone. Turn off Compact waiting workers too in Settings to compact only the orchestrator.",
} satisfies WhatsNewItem;
