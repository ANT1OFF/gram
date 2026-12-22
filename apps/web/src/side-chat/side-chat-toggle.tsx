import type { ThreadId } from "@gram/contracts";
import { MessageCircleMore } from "lucide-react";

import { useServes } from "@/api/use-serves";
import { ShellToggle } from "@/shell/shell-toggle";

import { toggleSideChat, useSideChatShown } from "./side-chat-store";

/** The title bar's way to the side chat of the thread it names; none on a server without them. */
export function SideChatToggle({ threadId }: { threadId: ThreadId | undefined }) {
  const served = useServes("sideChat.ask");
  const shown = useSideChatShown();
  if (!served || threadId === undefined) return null;
  return (
    <ShellToggle
      icon={MessageCircleMore}
      label={shown ? "Hide side chat" : "Side chat"}
      shortcutId="sideChat.toggle"
      pressed={shown}
      testId="side-chat-toggle"
      onClick={() => toggleSideChat(threadId)}
    />
  );
}
