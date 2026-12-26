import { useEmbedShell } from "@/embed/store";

/** Whether `pathname` is one of the New form's pages. */
export const isNewForm = (pathname: string): boolean =>
  pathname === "/new" || pathname === "/new-task" || pathname === "/new-workspace";

/**
 * The New form's page by name, as the title bar's path and the phone header both say it: "New
 * workspace" in the app's own noun for one ("New project"), else "New task".
 */
export const newFormName = (pathname: string, noun: string): string =>
  pathname === "/new-workspace" ? `New ${noun.toLowerCase()}` : "New task";

const FORM_AT = [
  ["/new", "thread"],
  ["/new-task", "task"],
  ["/new-workspace", "workspace"],
] as const;

/** `newFormName`, or the embedding app's name for its own form there. */
export const useNewFormName = (pathname: string, noun: string): string => {
  const form = FORM_AT.find(([at]) => at === pathname)?.[1];
  const title = useEmbedShell((s) => (form ? s.newForms[form]?.title : undefined));
  return title ?? newFormName(pathname, noun);
};
