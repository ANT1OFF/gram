import type { WhatsNewItem } from "../index";

export default {
  title: "Close older copies of Gram before upgrading",
  body: "This release changes how Gram stores threads and merge approvals. Once Gram upgrades that data, older versions can no longer use it.",
} satisfies WhatsNewItem;
