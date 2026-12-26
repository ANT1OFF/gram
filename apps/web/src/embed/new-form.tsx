import { useParams, useRouterState } from "@tanstack/react-router";
import { createElement, useState, type ReactNode } from "react";

import { draftHanded } from "@/composer/draft-prefill";
import { startFromHanded } from "@/composer/start-from-prefill";
import { workspaceCameFrom } from "@/shell/came-from";

import type { ShellNewForms } from "./contract";
import { useEmbedShell } from "./store";

const PATH = { thread: "/new", task: "/new-task", workspace: "/new-workspace" } as const;

/**
 * One of the New form's pages: the embedding app's, where it has one, else Gram's (`children`).
 * Gram's stays for as long as the page is open, so what is typed there isn't lost. The router
 * names the next address before this page is left: only its own is read here.
 */
export function NewForm({ of, children }: { of: keyof typeof PATH; children: ReactNode }) {
  const forms: ShellNewForms = useEmbedShell((s) => s.newForms);
  const { pathname, searchStr } = useRouterState({ select: (s) => s.location });
  const params: Readonly<Record<string, string>> = useParams({ strict: false });
  const gramsNow = () =>
    pathname === PATH[of] &&
    (draftHanded() || startFromHanded() || forms.keeps?.(pathname, searchStr) === true);
  const [grams, setGrams] = useState(gramsNow);
  const [workspace] = useState(workspaceCameFrom);
  const form = forms[of];
  if (form === undefined) return children;
  const toGrams = !grams && gramsNow();
  if (toGrams) setGrams(true);
  if (grams || toGrams) return children;
  return (
    <section
      data-testid="embed-page"
      data-path={PATH[of]}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      {createElement(form.component, {
        params: workspace === undefined ? params : { ...params, workspace },
      })}
    </section>
  );
}
