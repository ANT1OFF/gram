import type { WorkspaceId } from "@gram/contracts";
import { create } from "zustand";

import type { PersonKey } from "./work-people";
import { FOLDED_BY_DEFAULT, STATUS_GROUPS, type StatusGroupId } from "./workers-panel-model";

interface WorkersPanelState {
  readonly toggled: ReadonlySet<StatusGroupId>;
  readonly shown: ReadonlySet<StatusGroupId>;
  readonly whose: PersonKey | undefined;
  readonly doneAll: boolean;
  readonly docsFolded: boolean;
  readonly query: string | undefined;
  readonly queryFor: WorkspaceId | undefined;
  readonly place: { readonly scroll: number; readonly index: number } | undefined;
  toggleDocs: () => void;
  toggle: (id: StatusGroupId) => void;
  setShown: (id: StatusGroupId, on: boolean) => void;
  showAll: () => void;
  setWhose: (key: PersonKey | undefined) => void;
  setDoneAll: (all: boolean) => void;
  setQuery: (workspaceId: WorkspaceId, query: string | undefined) => void;
}

/** The list's folds, filter, search and place, kept while the pane shows a worker or a tab. */
export const useWorkersPanelStore = create<WorkersPanelState>()((set) => ({
  toggled: new Set(),
  shown: new Set(),
  whose: undefined,
  doneAll: false,
  docsFolded: false,
  query: undefined,
  queryFor: undefined,
  place: undefined,
  toggleDocs: () => set((s) => ({ docsFolded: !s.docsFolded })),
  toggle: (id) =>
    set((s) => {
      const toggled = new Set(s.toggled);
      if (!toggled.delete(id)) toggled.add(id);
      return { toggled };
    }),
  setShown: (id, on) =>
    set((s) => {
      const shown = new Set(s.shown);
      if (on) shown.add(id);
      else shown.delete(id);
      return { shown: shown.size === STATUS_GROUPS.length ? new Set() : shown };
    }),
  showAll: () => set({ shown: new Set() }),
  setWhose: (whose) => set({ whose }),
  setDoneAll: (doneAll) => set({ doneAll }),
  setQuery: (workspaceId, query) => set({ query, queryFor: workspaceId }),
}));

/** Whether a group is folded, its default and what the person did with it taken together. */
export const folded = (toggled: ReadonlySet<StatusGroupId>, id: StatusGroupId): boolean =>
  FOLDED_BY_DEFAULT.includes(id) !== toggled.has(id);
