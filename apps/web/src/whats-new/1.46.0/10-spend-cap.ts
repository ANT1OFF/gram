import type { WhatsNewItem } from "../index";

export default {
  title: "A spend cap reads as a spend cap",
  body: "When a model call is refused because a spending cap was reached, the thread says Spend cap reached with the provider's own words, rather than asking you to sign in again, and the orchestrator reads its worker as paused at the cap, not in error. Where the host offers one, a Raise cap button opens the page that raises it.",
} satisfies WhatsNewItem;
