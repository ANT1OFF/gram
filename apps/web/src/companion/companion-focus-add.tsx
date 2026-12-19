import { useState } from "react";

import { Button } from "@/components/ui/button";

import { readFocusSource } from "./companion-focus";
import { useCompanion } from "./companion-store";

/** Customize's small form that adds a focus by its MCP server's name and turns to it. */
export default function AddFocus({ onDone }: { onDone: () => void }) {
  const saveFocus = useCompanion((s) => s.saveFocus);
  const setFocus = useCompanion((s) => s.setFocus);
  const [server, setServer] = useState("");
  const [name, setName] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  return (
    <form
      data-testid="companion-add-focus"
      className="flex flex-col gap-1.5 px-1.5 pt-1"
      onSubmit={(event) => {
        event.preventDefault();
        const read = readFocusSource({ server, name });
        if (!read.ok) return setWhy(read.why);
        saveFocus(read.source);
        setFocus(read.source.id);
        onDone();
      }}
    >
      <label className="flex flex-col gap-0.5">
        <span className="text-subtle">MCP server</span>
        <input
          data-testid="companion-focus-server"
          value={server}
          onChange={(event) => setServer(event.target.value)}
          placeholder="as your agent's config names it"
          className="h-7 rounded-xs border border-edge bg-transparent px-1.5 outline-none focus-visible:border-primary"
        />
      </label>
      <label className="flex flex-col gap-0.5">
        <span className="text-subtle">Name</span>
        <input
          data-testid="companion-focus-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="the server's name when empty"
          className="h-7 rounded-xs border border-edge bg-transparent px-1.5 outline-none focus-visible:border-primary"
        />
      </label>
      {why !== undefined && <span className="text-destructive">{why}</span>}
      <div className="flex justify-end gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="xs" data-testid="companion-focus-save">
          Focus
        </Button>
      </div>
    </form>
  );
}
