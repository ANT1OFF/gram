import { Menu } from "@base-ui/react/menu";
import { CircleDot } from "lucide-react";
import type { ReactNode } from "react";

import { useEmbedShell } from "@/embed/store";
import { MENU_ITEM } from "@/lib/selection";

import { useCompanion } from "./companion-store";

/** View › Companion mode…, which opens the companion's setup. Gram mounted in another app has none. */
export function CompanionMenuItem({ keys }: { keys: ReactNode }) {
  const mountedElsewhere = useEmbedShell((s) => s.mounted);
  if (mountedElsewhere) return null;
  return (
    <Menu.Item
      data-testid="menu-companion"
      className={MENU_ITEM}
      onClick={() => useCompanion.getState().setSetupOpen(true)}
    >
      <CircleDot aria-hidden />
      Companion mode…
      {keys}
    </Menu.Item>
  );
}
