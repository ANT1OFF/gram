import { useEmbedShell } from "@/embed/store";
import { lazyPart } from "@/lib/lazy-part";

const action = lazyPart(() => import("@/embed/workspace-action"));

/** The embedding app's control for a workspace, whose code loads only where an app supplies one. */
export function EmbedWorkspaceAction({ placement }: { placement: "titlebar" | "phone" }) {
  const part = action.useModule(useEmbedShell((s) => s.workspaceAction !== undefined));
  return part && <part.EmbedWorkspaceAction placement={placement} />;
}
