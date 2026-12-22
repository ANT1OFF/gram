import type {
  HostedCompanionTarget,
  Project,
  ProjectId,
  WorkspaceId,
  WorkspaceState,
} from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cloud, Network, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useModelsSettled } from "@/composer/models";
import { cn } from "@/lib/utils";
import {
  createInput,
  emptyNewWorkspace,
  subscriptionWorkspaceCharter,
  toggleRepo,
  workspaceNameFor,
} from "@/orchestration/new-workspace-model";
import { useWorkspacesQuery } from "@/orchestration/use-orchestration";
import { projectNameOf } from "@/settings/workspace-settings-model";
import { useServerSettings } from "@/settings-sync/store";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { DialogShell, SHEET_WIDE } from "@/thread/dialog-shell";
import { useViewWorkspace } from "@/views/view-workspace";

import {
  hostedChoice,
  hostedName,
  hostedOfChoice,
  isHostedChoice,
  type HostedPick,
} from "./companion-hosted";
import { useHostedTargetsSettled } from "./companion-hosted-store";
import { useCompanion } from "./companion-store";
import { SkinCustomizer } from "./skin-customizer";
import { SkinPicker } from "./skin-picker";

const NEW = "new";

const close = () => useCompanion.getState().setSetupOpen(false);

/**
 * What the setup opens on. A linked choice stays; before there is one, a companion a hosted server
 * already keeps goes first, since it knows the person.
 */
export const setupPick = (
  local: { workspaces: readonly WorkspaceState[]; viewed: string | undefined },
  hosted: readonly HostedCompanionTarget[],
  linked: { workspaceId: string | undefined; hosted: HostedPick | undefined },
): string => {
  if (linked.hosted !== undefined) return hostedChoice(linked.hosted);
  const [first] = hosted;
  return first !== undefined && linked.workspaceId === undefined
    ? hostedChoice(first)
    : defaultPick(local.workspaces, linked.workspaceId, local.viewed);
};

/** The orchestrator the setup opens on: the linked one, the one in view, else any that runs. */
export const defaultPick = (
  workspaces: readonly WorkspaceState[],
  linked: string | undefined,
  viewed: string | undefined,
): WorkspaceId | typeof NEW =>
  (
    workspaces.find((w) => w.workspace.id === linked) ??
    workspaces.find((w) => w.workspace.id === viewed) ??
    workspaces.find((w) => w.workspace.orchestratorThreadId !== undefined) ??
    workspaces[0]
  )?.workspace.id ?? NEW;

/**
 * Companion setup, as few choices as a new personal bot: which orchestrator it talks to (one of
 * yours, a new one with a name, or the companion a hosted server keeps), its skin, and whether it pings. A new orchestrator works in
 * the repository of the workspace in view unless another is picked; its model and autonomy are
 * the new-workspace defaults. Turning it on saves the link and shows the companion.
 */
export function CompanionSetup() {
  const open = useCompanion((s) => s.setupOpen);
  if (!open) return null;
  return <SetupDialog />;
}

const pickedBefore = (choice: string, linked: HostedPick | undefined): HostedPick | undefined =>
  linked !== undefined && hostedChoice(linked) === choice ? linked : undefined;

const hostedTiles = (
  targets: readonly HostedCompanionTarget[],
  linked: HostedPick | undefined,
): readonly HostedPick[] =>
  linked === undefined || targets.some((each) => hostedChoice(each) === hostedChoice(linked))
    ? targets
    : [linked, ...targets];

function SetupDialog() {
  const companionKeys = useShortcutHint("view.companion");
  const api = useApi();
  const queryClient = useQueryClient();
  const linked = useCompanion((s) => s.workspaceId);
  const linkedHosted = useCompanion((s) => s.hosted);
  const { targets, settled: targetsSettled } = useHostedTargetsSettled();
  const savedPings = useCompanion((s) => s.pings);
  const savedSkin = useCompanion((s) => s.skin);
  const alreadyOn = useCompanion((s) => s.on);
  const viewed = useViewWorkspace();
  const { workspaces, settled } = useWorkspacesQuery();
  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
  });
  const settings = useServerSettings((s) => s.settings);
  const claude = useModelsSettled("claude");
  const codex = useModelsSettled("codex");

  const [picked, setPicked] = useState<string | undefined>(undefined);
  const pick =
    picked ??
    (settled && targetsSettled
      ? setupPick({ workspaces, viewed: viewed?.workspace.id }, targets, {
          workspaceId: linked,
          hosted: linkedHosted,
        })
      : undefined);
  const hosted =
    pick === undefined
      ? undefined
      : (hostedOfChoice(pick, targets) ?? pickedBefore(pick, linkedHosted));
  const [name, setName] = useState("");
  const [repos, setRepos] = useState<readonly ProjectId[] | undefined>(undefined);
  const defaultRepo = viewed?.workspace.homeProjectId ?? projects[0]?.id;
  const chosenRepos = repos ?? (defaultRepo === undefined ? [] : [defaultRepo]);
  const [changingRepos, setChangingRepos] = useState(false);
  const [pings, setPings] = useState(savedPings);
  const [skin, setSkin] = useState(savedSkin);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string>();

  const turnOn = async (event: FormEvent) => {
    event.preventDefault();
    if (pick === undefined || busy) return;
    if (isHostedChoice(pick)) {
      if (hosted === undefined) return setIssue("That companion isn't in reach any more.");
      const companion = useCompanion.getState();
      companion.linkHosted({ hosted, skin, pings });
      companion.setSetupOpen(false);
      companion.set(true);
      return;
    }
    setBusy(true);
    setIssue(undefined);
    try {
      let workspaceId: WorkspaceId;
      if (pick === NEW) {
        const draft = chosenRepos.reduce((each, id) => toggleRepo(each, id, true), {
          ...emptyNewWorkspace,
          name,
        });
        const starting = subscriptionWorkspaceCharter(
          settings,
          claude.settled ? claude.models : undefined,
          codex.settled ? codex.models : undefined,
        );
        const result = createInput(draft, starting, projects, workspaces);
        if ("error" in result) {
          setBusy(false);
          if (result.field === "repositories") setChangingRepos(true);
          return setIssue(result.error);
        }
        const state = await api.saveWorkspace(result.input);
        workspaceId = state.workspace.id;
        await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      } else {
        const known = workspaces.find((w) => w.workspace.id === pick);
        if (known === undefined) {
          setBusy(false);
          return setIssue("That workspace is gone. Pick another.");
        }
        workspaceId = known.workspace.id;
      }
      const has = workspaces.find((w) => w.workspace.id === workspaceId);
      if (has?.workspace.orchestratorThreadId === undefined) {
        await api.openOrchestrator({ workspaceId });
        await queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      }
      const companion = useCompanion.getState();
      companion.link({ workspaceId, skin, pings });
      companion.setSetupOpen(false);
      companion.set(true);
    } catch (error) {
      setBusy(false);
      setIssue(errorMessage(error) || "Couldn't start the orchestrator.");
    }
  };

  const placeholder =
    chosenRepos[0] === undefined
      ? "Name"
      : workspaceNameFor({ homeProjectId: chosenRepos[0] }, projects, workspaces);

  return (
    <DialogShell
      testId="companion-setup"
      className={SHEET_WIDE}
      title="Companion"
      description="A small icon on your desktop that you talk to. It follows the work and pings you."
      onClose={close}
    >
      <form onSubmit={(event) => void turnOn(event)} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-meta text-muted-foreground">Talks to</legend>
          <div role="radiogroup" aria-label="Talks to" className="grid grid-cols-3 gap-2">
            {hostedTiles(targets, linkedHosted).map((each) => (
              <Tile
                key={hostedChoice(each)}
                selected={pick === hostedChoice(each)}
                onSelect={() => setPicked(hostedChoice(each))}
                label={hostedName(each)}
                testId="companion-setup-hosted"
                icon={<Cloud aria-hidden className="size-icon-row text-muted-foreground" />}
              />
            ))}
            {workspaces.map((state) => (
              <Tile
                key={state.workspace.id}
                selected={pick === state.workspace.id}
                onSelect={() => setPicked(state.workspace.id)}
                label={state.workspace.name}
                trail={
                  state.workspace.orchestratorThreadId === undefined ? "Not started" : undefined
                }
                icon={<Network aria-hidden className="size-icon-row text-orchestrator" />}
              />
            ))}
            <Tile
              selected={pick === NEW}
              onSelect={() => setPicked(NEW)}
              label="New"
              testId="companion-setup-new"
              icon={<Plus aria-hidden className="size-icon-row text-muted-foreground" />}
            />
          </div>
          {hosted !== undefined && (
            <p className="mt-2 text-meta text-muted-foreground">
              The same companion as on {hosted.server}: its memory, goals and conversation come
              along.
            </p>
          )}
          {pick === NEW && (
            <div className="flex flex-col gap-2">
              <Input
                aria-label="Name"
                data-testid="companion-setup-name"
                autoFocus
                value={name}
                placeholder={placeholder}
                onChange={(event) => setName(event.target.value)}
              />
              <RepoLine
                projects={projects}
                chosen={chosenRepos}
                changing={changingRepos}
                onChange={() => setChangingRepos(true)}
                onToggle={(id, on) =>
                  setRepos(on ? [...chosenRepos, id] : chosenRepos.filter((each) => each !== id))
                }
              />
            </div>
          )}
        </fieldset>
        {hosted === undefined && (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-meta text-muted-foreground">Look</legend>
            <SkinPicker value={skin} onChange={setSkin} />
            <SkinCustomizer value={skin} onWear={setSkin} />
          </fieldset>
        )}
        <label className="flex items-center justify-between gap-3 text-body">
          <span>Notify me when something needs me or fails</span>
          <Switch checked={pings} onCheckedChange={setPings} data-testid="companion-setup-pings" />
        </label>
        {issue !== undefined && <FormError message={issue} />}
        <p className="text-meta text-subtle">
          The companion opens in its own window beside Gram. Double-click its icon to bring Gram
          forward{companionKeys === "" ? "." : `; ${companionKeys} opens or closes it.`}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            data-testid="companion-setup-on"
            disabled={busy || pick === undefined}
          >
            {alreadyOn ? "Save" : "Turn on companion"}
          </Button>
        </div>
      </form>
    </DialogShell>
  );
}

function Tile({
  selected,
  onSelect,
  label,
  trail,
  icon,
  testId,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  trail?: string | undefined;
  icon: React.ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-testid={testId}
      onClick={onSelect}
      className={cn(
        "flex min-w-0 flex-col items-center gap-1.5 rounded-lg border px-2 py-3 text-meta outline-none focus-visible:focus-ring",
        selected
          ? "border-primary bg-surface-2 text-foreground"
          : "border-edge text-muted-foreground hover:bg-surface-2",
      )}
    >
      {icon}
      <span className="w-full truncate text-center">{label}</span>
      {trail !== undefined && <span className="text-subtle">{trail}</span>}
    </button>
  );
}

function RepoLine({
  projects,
  chosen,
  changing,
  onChange,
  onToggle,
}: {
  projects: readonly Project[];
  chosen: readonly ProjectId[];
  changing: boolean;
  onChange: () => void;
  onToggle: (id: ProjectId, on: boolean) => void;
}) {
  if (!changing) {
    return (
      <p className="flex items-center gap-1 text-meta text-muted-foreground">
        <span className="truncate">
          Works in{" "}
          {chosen.length === 0
            ? "no repository yet"
            : chosen.map((id) => projectNameOf(projects, id)).join(", ")}
        </span>
        <Button type="button" size="xs" variant="link" onClick={onChange}>
          Change
        </Button>
      </p>
    );
  }
  return (
    <ul
      aria-label="Repositories"
      className="flex max-h-40 flex-col gap-1 overflow-y-auto text-meta"
    >
      {projects.map((project) => (
        <li key={project.id}>
          <label className="flex items-center gap-2">
            <Checkbox
              checked={chosen.includes(project.id)}
              onCheckedChange={(on) => onToggle(project.id, on === true)}
            />
            <span className="truncate">{projectNameOf(projects, project.id)}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}
