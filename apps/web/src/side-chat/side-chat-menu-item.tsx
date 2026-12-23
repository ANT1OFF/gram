import { Menu } from "@base-ui/react/menu";
import type { ThreadId } from "@gram/contracts";
import { MessageCircleMore } from "lucide-react";
import type { ReactNode } from "react";

import { useServes } from "@/api/use-serves";
import { MENU_ITEM } from "@/lib/selection";
import { FOLD_VIEW, useTitlebarSlot } from "@/shell/titlebar-slot";

import { toggleSideChat, useSideChatShown } from "./side-chat-store";

/** The side chat in words, for a title bar that has folded its button away. */
export function SideChatMenuItem({
  threadId,
  always = false,
  keys,
}: {
  threadId: ThreadId | undefined;
  /** The bar never has the button, whatever its width. */
  always?: boolean;
  keys: ReactNode;
}) {
  const served = useServes("sideChat.ask");
  const shown = useSideChatShown();
  const folded = useTitlebarSlot((s) => s.fold >= FOLD_VIEW);
  if ((!folded && !always) || !served || threadId === undefined) return null;
  return (
    <Menu.Item
      data-testid="folded-side-chat"
      className={MENU_ITEM}
      onClick={() => toggleSideChat(threadId)}
    >
      <MessageCircleMore aria-hidden />
      {shown ? "Hide side chat" : "Side chat"}
      {keys}
    </Menu.Item>
  );
}
