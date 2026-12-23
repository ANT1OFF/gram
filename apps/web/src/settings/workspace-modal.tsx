import { Tabs } from "@base-ui/react/tabs";
import type { WorkspaceId } from "@gram/contracts";
import { X } from "lucide-react";
import { Suspense, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FOCUS_RING_INSET } from "@/lib/selection";
import { cn } from "@/lib/utils";

import {
  PauseButton,
  useWorkspaceSettings,
  WorkspaceLoading,
  WorkspaceMarks,
  WorkspaceMenu,
  WorkspaceMissing,
  WorkspaceNotices,
} from "./workspace-page";
import { WORKSPACE_SECTIONS } from "./workspace-sections";

const SECTION_ITEMS = WORKSPACE_SECTIONS.map(({ id, label }) => ({ value: id, label }));

/**
 * A workspace's settings in the dialog over the page: its name and Pause along the top, its
 * sections down the side, and the picked one beside them. A phone has a picker for the list.
 */
export function WorkspaceSettingsModal({
  workspaceId,
  titleId,
  onClose,
}: {
  workspaceId: WorkspaceId;
  /** The heading's id, which names the dialog. */
  titleId: string;
  onClose: () => void;
}) {
  const { state, projects, changes, isPending } = useWorkspaceSettings(workspaceId);
  const [section, setSection] = useState(WORKSPACE_SECTIONS[0]!.id);
  return (
    <div data-testid="workspace-page" className="flex min-h-0 flex-1 flex-col text-reading">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border ps-5 pe-3 phone:gap-2 phone:ps-4 phone:pe-1">
        <h2
          id={titleId}
          data-testid="workspace-page-title"
          className="min-w-0 truncate font-heading text-title"
        >
          {state?.workspace.name ?? "Workspace settings"}
        </h2>
        {state !== undefined && (
          <div className="flex shrink-0 items-center gap-3 phone:hidden">
            <WorkspaceMarks state={state} />
          </div>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {state !== undefined && (
            <>
              <PauseButton state={state} changes={changes} />
              <WorkspaceMenu state={state} changes={changes} onLeave={onClose} />
            </>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Close"
            data-testid="workspace-sheet-close"
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </div>
      </header>
      {state === undefined ? (
        <div className="p-5">{isPending ? <WorkspaceLoading /> : <WorkspaceMissing />}</div>
      ) : (
        <Tabs.Root
          orientation="vertical"
          value={section}
          onValueChange={setSection}
          className="flex min-h-0 flex-1 phone:flex-col"
        >
          <Tabs.List
            activateOnFocus
            aria-label="Settings sections"
            className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-border bg-rail p-2 phone:hidden"
          >
            {WORKSPACE_SECTIONS.map(({ id, label, icon: Icon }) => (
              <Tabs.Tab
                key={id}
                value={id}
                className={cn(
                  "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-start text-body text-muted-foreground hover:text-foreground aria-selected:bg-rail-row-active aria-selected:font-medium aria-selected:text-foreground",
                  FOCUS_RING_INSET,
                )}
              >
                <Icon aria-hidden className="size-icon-row shrink-0" />
                {label}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <div className="hidden shrink-0 px-4 pt-3 phone:block">
            <Select
              value={section}
              items={SECTION_ITEMS}
              onValueChange={(next) => {
                if (next !== null) setSection(next);
              }}
            >
              <SelectTrigger aria-label="Section" className="h-11! w-full text-reading">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SECTION_ITEMS.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {WORKSPACE_SECTIONS.map(({ id, View }) => (
            <Tabs.Panel
              key={id}
              value={id}
              data-testid="workspace-settings-pane"
              className={cn(
                "flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-5 phone:px-4",
                FOCUS_RING_INSET,
              )}
            >
              <WorkspaceNotices state={state} changes={changes} />
              <Suspense fallback={null}>
                <View state={state} projects={projects} changes={changes} brief />
              </Suspense>
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      )}
    </div>
  );
}
