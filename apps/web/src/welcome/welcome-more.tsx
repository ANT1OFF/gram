import {
  ChevronRight,
  GitPullRequest,
  MessageSquare,
  Network,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ShortcutKbd } from "@/keyboard/use-shortcut-hint";
import { cn } from "@/lib/utils";
import { Expand } from "@/motion";
import { ResumeSessions } from "@/resume/resume-sessions";

import { useFirstRunRepos } from "./first-run-repos";

const STEPS: readonly { icon: LucideIcon; short: string; line: ReactNode }[] = [
  {
    icon: MessageSquare,
    short: "You give tasks",
    line: (
      <>
        In plain words, from New <ShortcutKbd id="thread.new" /> or an orchestrator's chat.
      </>
    ),
  },
  {
    icon: Network,
    short: "An orchestrator briefs workers",
    line: "One per workspace. It starts by surveying your repositories and suggesting first tasks, then splits each task into pieces and follows them through.",
  },
  {
    icon: GitPullRequest,
    short: "Workers carry it out",
    line: "Workers run Claude Code or Codex, each in its own worktree, on your own subscription.",
  },
];

type More = "how" | "import";

/** The welcome's folds under its repositories: how Gram works, and past CLI sessions to import. */
export function MoreAboutGram() {
  const [open, setOpen] = useState<More>();
  const toggle = (which: More) => setOpen((was) => (was === which ? undefined : which));
  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="-ml-2.5 flex flex-wrap items-center gap-1">
        <Disclosure
          open={open === "how"}
          testId="welcome-how"
          onClick={() => toggle("how")}
          label="How it works"
        />
        <Disclosure
          open={open === "import"}
          testId="welcome-import"
          onClick={() => toggle("import")}
          label="Import past CLI sessions"
        />
      </div>
      <Expand open={open === "how"}>
        {open === "how" && (
          <ol
            aria-label="How Gram works"
            data-testid="welcome-steps"
            className="flex flex-col gap-2 text-meta"
          >
            {STEPS.map(({ icon: Icon, short, line }) => (
              <li key={short} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2">
                <Icon aria-hidden className="mt-0.5 size-icon-row text-muted-foreground" />
                <span className="flex flex-col">
                  <span className="font-medium text-foreground">{short}</span>
                  <span className="text-muted-foreground">{line}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </Expand>
      <Expand open={open === "import"}>{open === "import" && <ImportSessions />}</Expand>
    </div>
  );
}

function Disclosure({
  open,
  testId,
  label,
  onClick,
}: {
  open: boolean;
  testId: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={open}
      data-testid={testId}
      onClick={onClick}
    >
      <ChevronRight
        data-icon="inline-start"
        className={cn("transition-transform duration-(--dur-fast)", open && "rotate-90")}
      />
      {label}
    </Button>
  );
}

function ImportSessions() {
  const { repos } = useFirstRunRepos();
  const [root, setRoot] = useState<string>();
  const folder = root ?? repos[0]?.root;
  return (
    <div data-testid="welcome-import-sessions" className="flex flex-col gap-2">
      <p className="text-meta text-muted-foreground">
        Pick up a Claude Code or Codex session you started in a terminal.
      </p>
      {repos.length > 1 && (
        <div
          role="radiogroup"
          aria-label="Sessions from"
          className="flex flex-wrap items-center gap-1"
        >
          {repos.map((repo) => (
            <button
              key={repo.root}
              type="button"
              role="radio"
              aria-checked={repo.root === folder}
              onClick={() => setRoot(repo.root)}
              className="rounded-md border border-border px-2 py-0.5 text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring aria-checked:choice-selected"
            >
              {repo.name}
            </button>
          ))}
        </div>
      )}
      {folder === undefined ? (
        <p className="text-meta text-muted-foreground">
          Pick a repository above first; sessions are listed by the folder they ran in.
        </p>
      ) : (
        <ResumeSessions key={folder} projectRoot={folder} />
      )}
    </div>
  );
}
