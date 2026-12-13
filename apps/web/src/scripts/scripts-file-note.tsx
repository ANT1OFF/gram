import { SCRIPTS_FILE } from "@gram/contracts";

/** Where scripts are saved, and that only a person runs one. */
export function ScriptsFileNote({ projects = 1 }: { projects?: number }) {
  return (
    <p className="text-meta text-muted-foreground">
      Saved in <code className="font-mono">{SCRIPTS_FILE}</code> in{" "}
      {projects > 1 ? "each project's folder" : "the project's folder"}, which you can also edit by
      hand. Only your click or key runs one; agents can't.
    </p>
  );
}
