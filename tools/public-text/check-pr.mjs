// A pull request's title and body, and its commits' messages, become public history when it
// merges: a squash merge copies the title and body into the commit on main, a merge or rebase
// keeps the commits. This holds that text to the same boundaries as the files
// (tools/scaffold-boundaries.mjs). The text is only ever data: it is read from the event payload
// or git and never reaches a shell, and only line numbers and rule names are printed.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { PUBLIC_REPOSITORY, publicTextIssues } from "../scaffold-boundaries.mjs";

/** Issues in each piece of text, as `{ where, line, message }`. */
export const textIssues = (pieces, options) =>
  pieces.flatMap(({ where, text }) =>
    publicTextIssues((text ?? "").replace(/\r\n?/g, "\n"), options).map((issue) => ({
      where,
      ...issue,
    })),
  );

const FIX = {
  pr: "Edit the pull request's title or description to say what the change does without it; this check reruns on the edit.",
  commit:
    "Reword the commit (`git rebase -i` and `reword`, or `git commit --amend`) and force-push the branch.",
};

/** The report: one line per issue, then how to fix each kind. Never the matching text. */
export const report = (issues, { annotate = false } = {}) => {
  const lines = issues.map(({ where, line, message }) =>
    annotate
      ? `::error title=Public text::${where}, line ${line}: ${message}`
      : `${where}, line ${line}: ${message}`,
  );
  const kinds = new Set(issues.map(({ where }) => (where.startsWith("Commit") ? "commit" : "pr")));
  return [
    ...lines,
    "",
    "This repository is public and its history keeps this text, so it names no private repository, product, host or organization.",
    ...[...kinds].map((kind) => FIX[kind]),
    "Link one way: the private side may name this pull request; this side names nothing private.",
    "The rules and the hashed name list are in tools/scaffold-boundaries.mjs.",
  ].join("\n");
};

const pullRequestCommits = async ({ api, repository, number, token }) => {
  const commits = [];
  // The endpoint lists at most 250 commits.
  for (let page = 1; page <= 3; page += 1) {
    const response = await fetch(
      `${api}/repos/${repository}/pulls/${number}/commits?per_page=100&page=${page}`,
      {
        headers: {
          accept: "application/vnd.github+json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      },
    );
    if (!response.ok)
      throw new Error(`Listing the pull request's commits: HTTP ${response.status}`);
    const batch = await response.json();
    commits.push(...batch.map(({ sha, commit }) => ({ sha, message: commit.message })));
    if (batch.length < 100) break;
  }
  return commits;
};

const localCommits = (range) =>
  execFileSync("git", ["log", "--format=%H%x00%B%x00", range], {
    encoding: "utf8",
    maxBuffer: 1 << 30,
  })
    .split("\0")
    .slice(0, -1)
    .reduce((pairs, value, index, all) => {
      if (index % 2 === 0) pairs.push({ sha: value.trim(), message: all[index + 1] });
      return pairs;
    }, []);

const commitPieces = (commits) =>
  commits.map(({ sha, message }) => ({
    where: `Commit ${sha.slice(0, 12)} message`,
    text: message,
  }));

const fromEvent = async (eventPath) => {
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const pr = event.pull_request;
  const repository = event.repository?.full_name ?? PUBLIC_REPOSITORY;
  const commits = await pullRequestCommits({
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    repository,
    number: pr.number,
    token: process.env.GITHUB_TOKEN,
  });
  return {
    repository,
    pieces: [
      { where: "Pull request title", text: pr.title },
      { where: "Pull request body", text: pr.body },
      ...commitPieces(commits),
    ],
  };
};

const fromArgs = () => {
  const { values } = parseArgs({
    options: {
      title: { type: "string" },
      "body-file": { type: "string" },
      commits: { type: "string", default: "origin/main..HEAD" },
    },
  });
  return {
    repository: PUBLIC_REPOSITORY,
    pieces: [
      ...(values.title === undefined ? [] : [{ where: "Title", text: values.title }]),
      ...(values["body-file"] === undefined
        ? []
        : [{ where: values["body-file"], text: readFileSync(values["body-file"], "utf8") }]),
      ...commitPieces(localCommits(values.commits)),
    ],
  };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const inActions = process.env.GITHUB_ACTIONS === "true";
  const eventPath = inActions ? process.env.GITHUB_EVENT_PATH : undefined;
  const { repository, pieces } = eventPath ? await fromEvent(eventPath) : fromArgs();
  const issues = textIssues(pieces, { repository });
  if (issues.length > 0) {
    console.error(report(issues, { annotate: inActions }));
    process.exit(1);
  }
  console.log(`Public text passes (${pieces.length} texts checked).`);
}
