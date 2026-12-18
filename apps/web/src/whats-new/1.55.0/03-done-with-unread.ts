import type { WhatsNewItem } from "../index";

export default {
  title: "A done report with a newer message unread isn't done",
  body: 'When a worker reports done while a message you or its orchestrator sent hasn\'t reached it yet, the orchestrator sees "done, with a newer message unread" and waits for its next report instead of moving on.',
} satisfies WhatsNewItem;
