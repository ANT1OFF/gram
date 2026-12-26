import { createFileRoute } from "@tanstack/react-router";

import { NewThreadDraft } from "@/composer/new-thread-draft";
import { NewForm } from "@/embed/new-form";

export const Route = createFileRoute("/new")({
  component: () => (
    <NewForm of="thread">
      <NewThreadDraft />
    </NewForm>
  ),
});
