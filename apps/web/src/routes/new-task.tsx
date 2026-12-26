import { WorkspaceId } from "@gram/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { NewTaskDraft } from "@/composer/new-task-draft";
import { NewForm } from "@/embed/new-form";

/** `?workspace=<id>` aims the draft at that workspace. */
export interface NewTaskSearch {
  readonly workspace?: WorkspaceId;
}

const isWorkspaceId = Schema.is(WorkspaceId);

export const Route = createFileRoute("/new-task")({
  validateSearch: (search: Record<string, unknown>): NewTaskSearch => {
    const workspace = search["workspace"];
    return isWorkspaceId(workspace) ? { workspace } : {};
  },
  component: NewTaskPage,
});

function NewTaskPage() {
  const { workspace } = Route.useSearch();
  return (
    <NewForm of="task">
      <NewTaskDraft initialWorkspace={workspace} />
    </NewForm>
  );
}
