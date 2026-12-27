import { useEmbedShell } from "@/embed/store";
import { lazyPart } from "@/lib/lazy-part";

const action = lazyPart(() => import("@/embed/workspace-action"));
const screen = lazyPart(() => import("@/shell/private-screen-chip"));

/** The embedding app's control for a workspace, whose code loads only where an app supplies one. */
export function EmbedWorkspaceAction({ placement }: { placement: "titlebar" | "phone" }) {
  const part = action.useModule(useEmbedShell((s) => s.workspaceAction !== undefined));
  return part && <part.EmbedWorkspaceAction placement={placement} />;
}

/** The private screen's chip. Most windows never show one, so it isn't in the first paint. */
export function PrivateScreenChip({ className }: { className: string }) {
  const part = screen.useModule(true);
  return part && <part.PrivateScreenChip className={className} />;
}
