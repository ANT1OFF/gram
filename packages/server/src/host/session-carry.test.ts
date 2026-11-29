// A host's side of carrying an agent's session: what it will read and write, and what it won't.
// Real files in temp folders; no agent runs.

import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { type CarriedSessionRef, isCarriedFileOf, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { removeDir, tempDir } from "../git/test-repo.ts";
import { encodeCwdExact } from "../orchestration/claude-project-path.ts";
import { sessionCarryOn, sessionCarryRootsFrom } from "./session-carry.ts";

const SESSION = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const THREAD = ThreadId.make("t-move");

const put = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const sha = (content: string) => createHash("sha256").update(content).digest("hex");

/** A machine: a home with Claude Code's and Codex's folders, and a host folder beside it. */
const machine = () => {
  const dir = tempDir();
  const home = join(dir, "home");
  const roots = sessionCarryRootsFrom({}, home, join(dir, "host"));
  return { dir, home, carry: sessionCarryOn(roots), projects: join(home, ".claude", "projects") };
};

const withMachines = <A, E>(
  body: (from: ReturnType<typeof machine>, to: ReturnType<typeof machine>) => Effect.Effect<A, E>,
) =>
  Effect.suspend(() => {
    const from = machine();
    const to = machine();
    return body(from, to).pipe(
      Effect.ensuring(Effect.sync(() => [from.dir, to.dir].forEach((dir) => removeDir(dir)))),
    );
  });

/** Copies every file the source lists to the other machine's staging, as a move does. */
const send = (
  from: ReturnType<typeof machine>,
  to: ReturnType<typeof machine>,
  ref: CarriedSessionRef,
  there: CarriedSessionRef,
) =>
  Effect.gen(function* () {
    const { files } = yield* from.carry.list(ref);
    for (const file of files) {
      const { data } = yield* from.carry.read({ ...ref, name: file.name, offset: 0, length: 1024 });
      yield* to.carry.write({ ...there, threadId: THREAD, name: file.name, offset: 0, data });
    }
    return files;
  });

describe("what names a session's file", () => {
  it("is only that session's own, under the agent's sessions folder", () => {
    for (const name of [`${SESSION}.jsonl`, `${SESSION}/subagents/agent-1.jsonl`])
      expect(isCarriedFileOf("claude", SESSION, name)).toBe(true);
    for (const name of [
      `${OTHER}.jsonl`,
      `${OTHER}/tool-results/a.txt`,
      `../${SESSION}.jsonl`,
      `${SESSION}/../../settings.json`,
      `/etc/passwd`,
      `memory/notes.md`,
      `${SESSION}.jsonl/`,
      "",
    ])
      expect(isCarriedFileOf("claude", SESSION, name)).toBe(false);
    expect(
      isCarriedFileOf("codex", SESSION, `2026/11/29/rollout-2026-11-29T08-00-00-${SESSION}.jsonl`),
    ).toBe(true);
    for (const name of [
      `2026/11/29/rollout-2026-11-29T08-00-00-${OTHER}.jsonl`,
      `../auth.json`,
      `auth.json`,
      `2026/11/29/../../../auth.json`,
      `2026/11/29/${SESSION}.jsonl`,
    ])
      expect(isCarriedFileOf("codex", SESSION, name)).toBe(false);
    expect(isCarriedFileOf("claude", "../x", "../x.jsonl")).toBe(false);
  });
});

describe("carrying a session's files between two machines", () => {
  it.effect(
    "a Claude Code session lands where the CLI looks for the new folder, byte for byte",
    () =>
      withMachines((from, to) =>
        Effect.gen(function* () {
          const old = "/srv/old/repo/.worktrees/feat";
          const next = "/workspace/new/repo/.worktrees/feat";
          const at = join(from.projects, encodeCwdExact(old));
          put(join(at, `${SESSION}.jsonl`), "the conversation\n");
          put(join(at, SESSION, "subagents", "agent-1.jsonl"), "a subagent\n");
          put(join(at, `${OTHER}.jsonl`), "another thread's conversation\n");
          put(join(at, "memory", "notes.md"), "the repo's memory\n");
          const ref: CarriedSessionRef = { agent: "claude", sessionId: SESSION, cwd: old };
          const there: CarriedSessionRef = { ...ref, cwd: next };

          const files = yield* send(from, to, ref, there);
          expect(files.map((file) => file.name).toSorted()).toEqual([
            `${SESSION}.jsonl`,
            `${SESSION}/subagents/agent-1.jsonl`,
          ]);
          // Until every file has arrived and been checked, nothing is where a CLI reads it.
          const landed = join(to.projects, encodeCwdExact(next));
          expect(existsSync(landed)).toBe(false);

          expect(yield* to.carry.place({ ...there, threadId: THREAD, files })).toMatchObject({
            placed: true,
          });
          expect(readFileSync(join(landed, `${SESSION}.jsonl`), "utf8")).toBe("the conversation\n");
          expect(readFileSync(join(landed, SESSION, "subagents", "agent-1.jsonl"), "utf8")).toBe(
            "a subagent\n",
          );
          expect(existsSync(join(landed, `${OTHER}.jsonl`))).toBe(false);
          expect(existsSync(join(landed, "memory"))).toBe(false);

          // Dropped where it left, only this session's files go.
          expect(yield* from.carry.drop({ ...ref, threadId: THREAD })).toEqual({ dropped: true });
          expect(existsSync(join(at, `${SESSION}.jsonl`))).toBe(false);
          expect(existsSync(join(at, SESSION))).toBe(false);
          expect(readFileSync(join(at, `${OTHER}.jsonl`), "utf8")).toBe(
            "another thread's conversation\n",
          );
          expect(existsSync(join(at, "memory", "notes.md"))).toBe(true);
        }),
      ),
  );

  it.effect("a Codex rollout lands under the same day in the other machine's Codex home", () =>
    withMachines((from, to) =>
      Effect.gen(function* () {
        const name = `2026/11/29/rollout-2026-11-29T08-00-00-${SESSION}.jsonl`;
        put(join(from.home, ".codex", "sessions", ...name.split("/")), "the rollout\n");
        put(join(from.home, ".codex", "auth.json"), "a sign-in\n");
        const ref: CarriedSessionRef = { agent: "codex", sessionId: SESSION, cwd: "/srv/repo" };
        const files = yield* send(from, to, ref, ref);
        expect(files).toEqual([{ name, size: 12, sha256: sha("the rollout\n") }]);
        expect(yield* to.carry.place({ ...ref, threadId: THREAD, files })).toMatchObject({
          placed: true,
        });
        expect(readFileSync(join(to.home, ".codex", "sessions", ...name.split("/")), "utf8")).toBe(
          "the rollout\n",
        );
        expect(existsSync(join(to.home, ".codex", "auth.json"))).toBe(false);
        // A gateway profile's home is never read or written.
        const refused = yield* from.carry.list({ ...ref, home: "gateway" }).pipe(Effect.flip);
        expect(refused._tag).toBe("InvalidState");
      }),
    ),
  );

  it.effect("no name reaches another session's file, a settings file or a sign-in", () =>
    withMachines((from, to) =>
      Effect.gen(function* () {
        const cwd = "/srv/repo";
        const at = join(from.projects, encodeCwdExact(cwd));
        put(join(at, `${SESSION}.jsonl`), "mine\n");
        put(join(at, `${OTHER}.jsonl`), "theirs\n");
        put(join(from.home, ".claude", ".credentials.json"), "a sign-in\n");
        // A link out of the session's folder is not followed.
        symlinkSync(join(from.home, ".claude", ".credentials.json"), join(at, `${SESSION}-link`));
        mkdirSync(join(at, SESSION));
        symlinkSync(join(from.home, ".claude", ".credentials.json"), join(at, SESSION, "leak"));
        const ref: CarriedSessionRef = { agent: "claude", sessionId: SESSION, cwd };

        expect((yield* from.carry.list(ref)).files.map((file) => file.name)).toEqual([
          `${SESSION}.jsonl`,
        ]);
        for (const name of [
          `${OTHER}.jsonl`,
          `${SESSION}/../../../.credentials.json`,
          `../../.credentials.json`,
          `${SESSION}/leak`,
        ]) {
          const read = yield* from.carry
            .read({ ...ref, name, offset: 0, length: 64 })
            .pipe(Effect.flip);
          expect(read._tag).toBe("InvalidState");
        }
        for (const name of [`${OTHER}.jsonl`, `../../settings.json`, `${SESSION}/../x`]) {
          const write = yield* to.carry
            .write({ ...ref, threadId: THREAD, name, offset: 0, data: "eA==" })
            .pipe(Effect.flip);
          expect(write._tag).toBe("InvalidState");
        }
        expect(existsSync(join(to.home, ".claude"))).toBe(false);
      }),
    ),
  );

  it.effect("a link anywhere on the way to a session's file is never read or written through", () =>
    withMachines((from, to) =>
      Effect.gen(function* () {
        const cwd = "/srv/repo";
        const ref: CarriedSessionRef = { agent: "claude", sessionId: SESSION, cwd };
        // The project's folder is a link to a folder elsewhere that holds a file of that name.
        const elsewhere = join(from.dir, "elsewhere");
        put(join(elsewhere, `${SESSION}.jsonl`), "not this session's\n");
        mkdirSync(from.projects, { recursive: true });
        symlinkSync(elsewhere, join(from.projects, encodeCwdExact(cwd)));
        expect((yield* from.carry.list(ref)).files).toEqual([]);
        const read = yield* from.carry
          .read({ ...ref, name: `${SESSION}.jsonl`, offset: 0, length: 64 })
          .pipe(Effect.flip);
        expect(read._tag).toBe("InvalidState");

        // A second name for a file (a hard link) is not the session's own either.
        const other = machine();
        const real = join(other.projects, encodeCwdExact(cwd), `${SESSION}.jsonl`);
        put(real, "the conversation\n");
        linkSync(real, join(other.dir, "another-name"));
        expect((yield* other.carry.list(ref)).files).toEqual([]);
        removeDir(other.dir);

        // Where it lands, a project folder that is a link takes nothing, and nothing goes through it.
        const outside = join(to.dir, "outside");
        mkdirSync(outside);
        mkdirSync(to.projects, { recursive: true });
        symlinkSync(outside, join(to.projects, encodeCwdExact(cwd)));
        const data = Buffer.from("the conversation\n").toString("base64");
        const file = { name: `${SESSION}.jsonl`, size: 17, sha256: sha("the conversation\n") };
        yield* to.carry.write({ ...ref, threadId: THREAD, name: file.name, offset: 0, data });
        const placed = yield* to.carry
          .place({ ...ref, threadId: THREAD, files: [file] })
          .pipe(Effect.flip);
        expect(placed._tag).toBe("InvalidState");
        expect(readdirSync(outside)).toEqual([]);
      }),
    ),
  );

  it.effect(
    "a move taken back removes what it put there, never a session that was there before",
    () =>
      withMachines((from, to) =>
        Effect.gen(function* () {
          const old = "/srv/old/repo";
          const next = "/srv/new/repo";
          const ref: CarriedSessionRef = { agent: "claude", sessionId: SESSION, cwd: old };
          const there: CarriedSessionRef = { ...ref, cwd: next };
          put(join(from.projects, encodeCwdExact(old), `${SESSION}.jsonl`), "the conversation\n");
          put(join(from.projects, encodeCwdExact(old), SESSION, "tool-results", "a.txt"), "out\n");
          // The machine it moves to kept a copy of the conversation from an earlier stay, in the
          // folder of another path, and already has one of the files where this move puts them.
          const kept = join(to.projects, encodeCwdExact("/srv/earlier/repo"), `${SESSION}.jsonl`);
          put(kept, "the conversation as it was then\n");
          const landed = join(to.projects, encodeCwdExact(next));
          put(join(landed, `${SESSION}.jsonl`), "the conversation\n");

          const files = yield* send(from, to, ref, there);
          const placed = yield* to.carry.place({ ...there, threadId: THREAD, files });
          expect(placed).toEqual({ placed: true, installed: [`${SESSION}/tool-results/a.txt`] });

          // Taken back: only what this move installed goes.
          yield* to.carry.drop({ ...there, threadId: THREAD, only: placed.installed ?? [] });
          expect(existsSync(join(landed, SESSION, "tool-results", "a.txt"))).toBe(false);
          expect(readFileSync(join(landed, `${SESSION}.jsonl`), "utf8")).toBe("the conversation\n");
          expect(readFileSync(kept, "utf8")).toBe("the conversation as it was then\n");
          // A move that placed nothing takes nothing back, wherever a session of that id is.
          yield* to.carry.drop({ ...there, threadId: THREAD, only: [] });
          expect(existsSync(join(landed, `${SESSION}.jsonl`))).toBe(true);
          expect(existsSync(kept)).toBe(true);
        }),
      ),
  );

  it.effect(
    "a file that arrived changed places nothing, and a different session is never replaced",
    () =>
      withMachines((from, to) =>
        Effect.gen(function* () {
          const cwd = "/srv/repo";
          const ref: CarriedSessionRef = { agent: "claude", sessionId: SESSION, cwd };
          put(join(from.projects, encodeCwdExact(cwd), `${SESSION}.jsonl`), "the conversation\n");
          put(
            join(from.projects, encodeCwdExact(cwd), SESSION, "tool-results", "a.txt"),
            "output\n",
          );
          const landed = join(to.projects, encodeCwdExact(cwd));

          // One file's bytes differ from what the source said of it: none is placed.
          const files = yield* send(from, to, ref, ref);
          const tampered = files.map((file) =>
            file.name.endsWith("a.txt") ? { ...file, sha256: sha("something else") } : file,
          );
          expect(
            yield* to.carry.place({ ...ref, threadId: THREAD, files: tampered }),
          ).toMatchObject({
            placed: false,
          });
          expect(existsSync(landed)).toBe(false);

          // A session of that id is there already with other content: it stays as it is.
          put(join(landed, `${SESSION}.jsonl`), "a conversation that was here first\n");
          const again = yield* send(from, to, ref, ref);
          expect(yield* to.carry.place({ ...ref, threadId: THREAD, files: again })).toMatchObject({
            placed: false,
          });
          expect(readFileSync(join(landed, `${SESSION}.jsonl`), "utf8")).toBe(
            "a conversation that was here first\n",
          );
          expect(existsSync(join(landed, SESSION))).toBe(false);
        }),
      ),
  );
});
