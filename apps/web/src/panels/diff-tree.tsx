import type { DiffFile } from "@gram/contracts";
import { Check, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";

import { pathDragProps, type DraggedPath } from "@/composer/path-drag";
import { cn } from "@/lib/utils";

import { FILE_STATUS } from "./diff-files";
import type { DiffTreeNode } from "./diff-tree-model";
import type { Viewed } from "./use-viewed";
import { treeKeyDown } from "./files/file-tree";

const indent = (depth: number) => ({ paddingInlineStart: `${(depth - 1) * 12 + 4}px` });

/**
 * The changed files as a folder tree, each with its status and +/− counts; choosing one calls
 * `onJump`. Folders start open. One Tab stop, with the Files panel's keys: ↑ ↓ Home End move, → / ←
 * open and close a folder or step into and out of it, ⏎ jumps to a file. A file drags as `dragOf`
 * says, into the composer as a mention.
 */
export function DiffTree({
  nodes,
  selected,
  onJump,
  className,
  dragOf,
  viewed,
}: {
  nodes: readonly DiffTreeNode[];
  selected: string | undefined;
  onJump: (path: string) => void;
  className?: string;
  /** What a file that still exists drags as: a mention for the composer. */
  dragOf?: ((path: string) => DraggedPath) | undefined;
  viewed?: Viewed | undefined;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string>();
  const treeRef = useRef<HTMLUListElement>(null);
  const toggle = (key: string) =>
    setClosed((set) => {
      const next = new Set(set);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  // oxlint-disable-next-line react/exhaustive-deps -- runs after every render, and only sets state when the Tab stop must move
  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree || tree.querySelector('[role="treeitem"][tabindex="0"]')) return;
    const first = tree.querySelector<HTMLElement>('[role="treeitem"]')?.dataset["key"];
    if (first !== undefined && first !== active) setActive(first);
  });

  const level = (items: readonly DiffTreeNode[], depth: number, section = ""): ReactNode =>
    items.map((node) => {
      if (node.kind === "section") {
        return (
          <li key={`section:${node.name}`} role="none" className="not-first:pt-2">
            <p aria-hidden className="px-1 pb-0.5 text-muted-foreground">
              {node.name}
            </p>
            <ul role="group" aria-label={node.name}>
              {level(node.children, depth, node.name)}
            </ul>
          </li>
        );
      }
      const key = node.kind === "dir" ? `dir:${section}:${node.path}` : node.file.path;
      const common = {
        role: "treeitem",
        "aria-level": depth,
        "data-key": key,
        tabIndex: active === key ? 0 : -1,
        className: "group/row outline-none",
        onFocus: (event: FocusEvent<HTMLLIElement>) => {
          if (event.target === event.currentTarget) setActive(key);
        },
      } as const;
      if (node.kind === "dir") {
        const open = !closed.has(key);
        return (
          <li
            key={key}
            {...common}
            aria-label={node.name}
            aria-expanded={open}
            onClick={(event) => {
              event.stopPropagation();
              toggle(key);
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (
                event.key === "Enter" ||
                event.key === " " ||
                event.key === (open ? "ArrowLeft" : "ArrowRight")
              ) {
                event.preventDefault();
                toggle(key);
              }
            }}
          >
            <Row depth={depth} title={node.path}>
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-move-fast)",
                  open && "rotate-90",
                )}
              />
              {open ? (
                <FolderOpen aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
              ) : (
                <Folder aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 truncate">{node.name}</span>
            </Row>
            {open && <ul role="group">{level(node.children, depth + 1, section)}</ul>}
          </li>
        );
      }
      return (
        <li
          key={key}
          {...common}
          aria-label={node.name}
          aria-selected={selected === node.file.path}
          {...(dragOf && node.file.status !== "deleted"
            ? pathDragProps(dragOf(node.file.path))
            : {})}
          onClick={(event) => {
            event.stopPropagation();
            onJump(node.file.path);
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onJump(node.file.path);
            }
          }}
        >
          <FileRow
            file={node.file}
            name={node.name}
            depth={depth}
            selected={selected === node.file.path}
            viewed={viewed?.of(node.file.path) === "viewed"}
          />
        </li>
      );
    });

  return (
    <ul
      ref={treeRef}
      role="tree"
      aria-label="Changed files"
      data-testid="diff-tree"
      className={cn("p-1 text-meta", className)}
      onKeyDown={treeKeyDown}
    >
      {level(nodes, 1)}
    </ul>
  );
}

function Row({
  depth,
  title,
  selected = false,
  children,
}: {
  depth: number;
  title: string;
  selected?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      title={title}
      style={indent(depth)}
      className={cn(
        "flex h-6 cursor-default items-center gap-1.5 rounded-sm pe-1.5 hover:bg-accent group-focus-visible/row:ring-2 group-focus-visible/row:ring-ring/50",
        selected && "bg-accent text-foreground",
      )}
    >
      {children}
    </div>
  );
}

function FileRow({
  file,
  name,
  depth,
  selected,
  viewed,
}: {
  file: DiffFile;
  name: string;
  depth: number;
  selected: boolean;
  viewed: boolean;
}) {
  const status = FILE_STATUS[file.status];
  return (
    <Row depth={depth} title={`${file.path} · ${status.label}`} selected={selected}>
      <span className="flex size-3 shrink-0 items-center text-muted-foreground">
        {viewed && <Check aria-label="Viewed" className="size-icon-chip" />}
      </span>
      <status.icon aria-hidden className={cn("size-icon-row shrink-0", status.tone)} />
      <span className="sr-only">{status.label}</span>
      <span className={cn("min-w-0 flex-1 truncate font-mono", viewed && "text-muted-foreground")}>
        {name}
      </span>
      {(file.additions > 0 || file.deletions > 0) && (
        <span className="shrink-0 font-mono tabular-nums">
          {file.additions > 0 && (
            <span className="text-success">+{file.additions.toLocaleString()}</span>
          )}
          {file.additions > 0 && file.deletions > 0 && " "}
          {file.deletions > 0 && (
            <span className="text-destructive">−{file.deletions.toLocaleString()}</span>
          )}
        </span>
      )}
    </Row>
  );
}
