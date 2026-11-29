import type { WhatsNewItem } from "../index";

export default {
  title: "Workers carry on after a kill or a late reconnect",
  body: "When a worker's Claude Code or Codex is killed while its machine stays up, the worker continues: it checks what the interrupted step already did and changes that step before trying again. A joined machine that comes back on the same disk within 30 minutes picks its interrupted work up, and a worker whose hosted machine ran out of memory or was evicted is told so.",
} satisfies WhatsNewItem;
