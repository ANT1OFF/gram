import type { WhatsNewItem } from "../index";

export default {
  title: "The shared folder says when it nears a limit, and keeps secrets out",
  body: "The orchestrator and the app are told when the shared folder reaches or nears a limit (5,000 files, 64 MiB a file, 2 GiB on a machine) or refuses a round's deletes. A file whose name looks like a credential, or starts with a dot, stays on its own machine and is never copied. Sync rounds are shorter and cheaper, and a session can tell what has arrived yet.",
} satisfies WhatsNewItem;
