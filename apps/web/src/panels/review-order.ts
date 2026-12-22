import { generatedKind, type DiffFile } from "@gram/contracts";

import { buildDiffTree, type DiffTreeNode, type DiffTreeSection } from "./diff-tree-model";

/** What a changed file is to its reviewer: the change itself, its tests, or what a tool wrote. */
export type ReviewKind = "source" | "test" | "generated";

const TEST_FOLDER =
  /(?:^|\/)(?:__tests__|__mocks__|__fixtures__|tests?|specs?|e2e|fixtures|testdata)\//i;
const TEST_NAME =
  /[.\-_](?:test|spec)s?\.[^./]+$|(?:^|\/)test_[^/]+\.py$|(?:Test|Tests|Spec)\.[^./]+$/;
const GENERATED_FOLDER = /(?:^|\/)(?:__snapshots__|__generated__|generated)\//;
const GENERATED_NAME = /\.snap$|\.(?:gen|generated|g)\.[^./]+$|\.pb\.go$|_pb2?\.[^./]+$/;

/** `path`'s kind by its folders and name, which is all a list knows before a patch is read. */
export function reviewKind(path: string): ReviewKind {
  if (
    generatedKind(path) !== undefined ||
    GENERATED_FOLDER.test(path) ||
    GENERATED_NAME.test(path)
  ) {
    return "generated";
  }
  return TEST_FOLDER.test(path) || TEST_NAME.test(path) ? "test" : "source";
}

const SECTIONS: readonly { readonly kind: ReviewKind; readonly label: string }[] = [
  { kind: "source", label: "Source" },
  { kind: "test", label: "Tests" },
  { kind: "generated", label: "Generated" },
];

/**
 * The changed files as the tree shows them, in the order to review them: source, then tests, then
 * generated files, each a section of its own; a change of one kind has no sections.
 */
export function reviewTree(files: readonly DiffFile[]): DiffTreeNode[] {
  const sections = SECTIONS.flatMap(({ kind, label }): DiffTreeSection[] => {
    const own = files.filter((file) => reviewKind(file.path) === kind);
    return own.length === 0 ? [] : [{ kind: "section", name: label, children: buildDiffTree(own) }];
  });
  return sections.length === 1 ? sections[0]!.children : sections;
}
