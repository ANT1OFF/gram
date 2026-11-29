import type { WhatsNewItem } from "../index";

export default {
  title: "The shared folder can't be emptied by a machine that lost its copy",
  body: "A machine that comes back with an empty or replaced copy of the workspace's shared folder no longer deletes the files everywhere else: its copy is filled again instead. Gram also refuses any round that would delete many files at once, more than 20 and a tenth of the folder or a whole folder of them, and copies them back. A delete that does go through moves the file to the folder's trash for seven days. To remove a large folder on purpose, delete it a little at a time.",
} satisfies WhatsNewItem;
