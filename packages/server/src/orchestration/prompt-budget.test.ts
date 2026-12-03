// What each role costs before it reads a word of its task: its system prompt and the definitions
// of the Gram tools its sessions are bound with, spent on the user's subscription at every open.
// Each limit sits about 5% over the size measured when it was set, so neither grows without
// anyone deciding it should. Lower a limit when its text shrinks; raise one only on purpose, in
// the change that needs the room, and say so there.
import { describe, expect, it } from "@effect/vitest";
import { listedInputSchema } from "@gram/agents";
import type { AgentKind, Autonomy, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AppToolRegistry } from "../app-tools/registry.ts";
import { hasGit } from "../git/test-repo.ts";
import { plainPrompt, rolePrompt, workerPrompt } from "./prompt.ts";
import { makeWorld, withServer } from "./test-harness.ts";

type Role = "orchestrator" | "worker" | "plain";
const ROLES: ReadonlyArray<Role> = ["orchestrator", "worker", "plain"];

/**
 * Characters, prompt and tools together. Measured on 2026-11-02 at 59,373, 33,022 and 22,669.
 * Characters rather than tokens: no tokenizer is a dependency, and the ratio moves little. Raised
 * on 2026-11-03 for the `ciStuck`, `machine`, `freezeLifted`, `releasePublished` and
 * `versionChanged` wake conditions and `merge_freeze` (measured last at 62,853, 36,747 and 25,071),
 * then trimmed the same day back under the sizes measured before condition wakes (59,504, 33,500
 * and 22,669): `schedule_wake` lists its condition flat (`WakeConditionInput`), and prompts and
 * tool descriptions lost their repeats. Measured then at 58,957, 33,497 and 22,649; each limit
 * sits about 4% over. The worker's raised on 2026-11-05, on purpose, for two worker tools that
 * routines and workspace memory need (#198 with #199 merged in): `memory_list` and `memory_read`,
 * read-only, with the prompt's line on when to look; and `routine_create`, whose call from a worker
 * always asks the user. Its description was cut first; measured then at 35,470, about 4% under it.
 * The orchestrator's raised on 2026-11-09, on purpose, for `spawn_worker`'s `machine` (a worker
 * on a joined machine), its line cut to one sentence first. Raised again on 2026-11-09, on purpose,
 * for two routing lines (check for a live owner before spawning; start on the likeliest reading),
 * with the duplicate `title` line cut first; measured then at 61,747. Held on 2026-11-10 for the
 * recommended model tiers' line (the effort ladder and the cross-vendor review): the worker-model
 * line lost its example list to make room, since each `tier:` entry carries its own note.
 * The orchestrator's raised on 2026-11-12, on purpose, for `spawn_worker`'s `browser` (a worker
 * lent the user's own browser): one clause, with why a spawn went without it left to the result's
 * `warning`; measured then at 61,871.
 * The orchestrator's raised on 2026-11-14, on purpose, for `send_message`'s `userAnswers` (the
 * user's answer to a worker question, copied from the record when a ruling is passed on): one
 * clause in the prompt and the parameter itself, with the rest told by the digest that
 * carries the answer; measured then at 61,998. The worker's held: `send_message` is every
 * thread's, so its text lost two words to make room for the parameter.
 * The orchestrator's raised again on 2026-11-14, on purpose and at the user's word, for how it
 * talks to the user: it answers every message in its turn, backs a claim with what it checked,
 * writes the catch-up after an absence in one fixed shape and asks a decision once with a
 * recommendation, and reads the ledger before it says where things stand; measured then at 62,771. The worker's held, at 36,827, with its report now
 * saying what it ran and what it did not check.
 * The orchestrator's raised on 2026-11-14, on purpose, for `record_user_answer` (the user's answer
 * to a worker question given in a message rather than on its card, recorded as their own words):
 * one short description and half a prompt sentence; measured then at 63,472. The worker's raised
 * with it, for the same tool and one prompt line; measured then at 37,493.
 * All three raised on 2026-11-14, on purpose, for one `merge_when_ready` sentence on full auto:
 * a PR whose head branch the worker's worktree doesn't hold is refused with how to check it out,
 * never put to the user, and dropping an intent never asks. It was cut down first, with the rest
 * told by the refusal and the result's `gateWarning`, and `set_auto_merge` and `local_check` left
 * to their refusals; measured then at 63,617, 37,638 and 23,583.
 * The orchestrator's held on 2026-11-15 after `spawn_worker`'s `sandbox` (a worker on a machine of
 * its own, #659) came in at 64,590: its sentence was cut down, with what to do over the total left
 * to the `over_total` refusal and idle pausing to docs/EMBEDDING.md, and `spawn_worker`,
 * `add_worker_repo` and the prompt lost what the prompt, the held and route-offer results and the
 * `ask_user` and `list_workers` descriptions already say; measured then at 63,329.
 * Both raised on 2026-11-15, on purpose, for memory every worker writes too: `memory_write`,
 * `memory_append`, `memory_edit` and `memory_delete` bound for workers, with `revision` on the
 * write and the delete, and the prompts' lines on notes, the index and who curates. The four
 * descriptions were cut first; measured then at 63,824 and 40,214.
 * The orchestrator's raised on 2026-11-15, on purpose, for `search_transcripts` (full-text search
 * over the workspace's own conversations) and its half sentence in the memory section. Its
 * description was cut down first and its input aliases dropped; measured then at 64,987. The
 * worker's held.
 * All three held on 2026-11-16 for the council (up to three reviewers on other models, sending
 * their findings to the author): the orchestrator's review sentence was rewritten to cover it and
 * moved out of full autonomy's lines to every level's, its merge hold left there; its line on
 * cross-harness review was dropped, now said in it, and its sentence on when to archive workers
 * cut, which Housekeeping says. The worker's got one line, and its line on `message_orchestrator`
 * lost what that tool's description says (no thread ID; prefer `report`). Measured at 65,268 and
 * 41,742 before, 65,366 and 41,868 after; the plain prompt is unchanged at 23,646.
 * The orchestrator's raised on 2026-11-18, on purpose, for `spawn_worker`'s `conversations` (handing
 * a host's conversation to a worker): the parameter and one short sentence, with how `reply` works
 * left to its own description; measured then at 65,523.
 * The orchestrator's raised on 2026-11-19, on purpose, for `freeze_merges` restoring auto-merge
 * only on the head it disarmed (the November security batch): its clause was cut first; measured
 * then at 65,603. The worker's raised with it, for the same tool; measured then at 41,948.
 * The orchestrator's raised on 2026-11-23, on purpose and at the user's word, for withdrawing what
 * its own workers left on Waiting on you rather than leaving the user to tick it done:
 * `resolve_wait`'s and `list_waits`'s `threadId`, bound for the orchestrator alone, and
 * `resolve_wait`'s `ending`. Both descriptions and `wait_on_user`'s were cut first; measured then
 * at 65,748. The worker's held, down to 41,918.
 * The worker's raised on 2026-11-24, on purpose, for `request_resources` (a worker's machine of its
 * own runs small and asks for more before a heavy step; the user asked that workers manage this
 * themselves). Bound for workers alone, with its description cut to two sentences and the prompt's
 * line shown only on such a machine; measured then at 42,495. The orchestrator's held, its machine
 * line grown by one short sentence.
 * The orchestrator's raised on 2026-11-24, on purpose and at the user's word, for keeping the
 * whole workspace's Waiting on you true: `list_waits` across every thread of the workspace,
 * archived workers' among them, `wait_on_user`'s `threadId` to edit another thread's item, and
 * `resolve_wait`'s `deleted` ending. The descriptions were cut first, `list_waits`'s field list
 * among them; measured then at 65,947. The worker's held.
 * Both raised on 2026-11-24, on purpose and at the user's word, for packing workers onto hosted
 * machines (the orchestrator and the workers themselves decide how tightly): `spawn_worker`'s
 * `sandbox` gains `shared` and `exclusive`, `list_workers` says who shares a machine, and
 * `worker_machines` is bound for both, since a worker sees who it shares its machine with. Its
 * description was cut to two sentences first. The prompts are measured as a hosted session gets
 * them from here on (`workerMachines`, `ownMachine`, `sharedMachine`), which they weren't before:
 * the lines on machines are the longest variant; measured then at 67,962 and 43,560.
 * All three lowered on 2026-11-26. `read_playbook` came in with three on-demand playbooks
 * (docs/orchestration/playbooks/), which took the examples and recovery recipes out of some thirty
 * tool descriptions, and a line in each role prompt on when to read them. Tools are now measured
 * by their listed input schema (`listedInputSchema`), as sessions get them: without Effect's
 * non-finite number strings, safe-integer bounds and default `additionalProperties`. Measured
 * then at 65,134, 41,438 and 22,191.
 * The orchestrator's raised by 200 on 2026-11-28 for `list_workers`' `reports`, which gives a
 * worker's reports whole where a digest quotes only an excerpt and the newest five: before it, a
 * report past the excerpt couldn't be read back. Measured then at 65,324; it is the price of
 * digests that quote less.
 * All three lowered on 2026-11-28, after a review of every text agents read. The role prompts lost
 * what a playbook, a tool's description or the digest itself already says (the orchestrator's
 * system prompt went from 20,174 characters to 15,290, the worker's from 8,299 to 6,823), with the
 * reviewer and council recipe and the limit and hold rules of a spawn moved into the
 * `coordinate-workers-and-wakes` playbook; `spawn_worker`, `merge_when_ready`, `local_check`,
 * `list_workers` and the question tools lost the same repeats. Measured before at 62,413, 40,674 and
 * 22,181, and after at 56,528, 39,005 and 21,915; each limit sits about 1% over.
 * All three raised by 530 on 2026-11-29, on purpose, for `shared_status` and `shared_wait`, which
 * every role gets (a session can tell "not written yet" from "not arrived yet" in the shared
 * folder, and wait for a file by name): 526 characters for both, their descriptions cut to one
 * sentence each first. Measured before at 56,617, 39,094 and 21,936, and after at 57,143, 39,620
 * and 22,462.
 * The orchestrator's raised by 80 on 2026-11-29, on purpose, for `heavy_steps` (the user's ruling
 * that the orchestrator sets whether heavy steps on a shared machine take turns or grow, with no
 * card): one sentence and its two inputs, cut to that first. Measured then at 57,568.
 * The orchestrator's raised by 1,087 on 2026-11-29, on purpose, for `move_worker` (one of its own
 * workers moved to another machine with its conversation and its work): 1,087 characters, of
 * which about 800 are the `sandbox` choices it takes as `spawn_worker` does, its description cut
 * from 900 characters to 350 first, with what moved and what didn't left to the result. Measured
 * without it at 57,576 and with it at 58,663.
 * The orchestrator's and the worker's raised by 678 on 2026-12-02, on purpose, for `shared_ls` and
 * `shared_history`, which read the shared folder from its log so the orchestrator and workers can
 * see what is there and what to tidy without the user: one sentence each and their inputs' length
 * limits and paging, which bound what a call takes and answers; not bound for plain threads.
 * Measured then at 59,341 and 40,408.
 * The orchestrator's raised by 1,205 and the worker's by 493 on 2026-12-03, on purpose, for the
 * shared folder's tools that write: `shared_restore` for both, which puts a version back keeping
 * what it replaces, and `shared_rm` and `shared_archive` for the orchestrator alone, so it keeps
 * the folder tidy without the user. One sentence each, which says a delete is restorable for at
 * most its days, less if the store fills, and one `after` input each, which carries a batch on
 * past the 500 files a call tries. Measured then at 60,546 and 40,901.
 */
const BUDGET: Readonly<Record<Role, number>> = {
  orchestrator: 60_580,
  worker: 40_901,
  plain: 22_580,
};

const AUTONOMIES: ReadonlyArray<Autonomy> = ["supervised", "publish", "full"];
const AGENTS: ReadonlyArray<AgentKind> = ["claude", "codex"];

/** A role's system prompt for synthetic names, at one level and harness. */
const promptOf = (role: Role, autonomy: Autonomy, agent: AgentKind): string => {
  switch (role) {
    case "orchestrator":
      return rolePrompt({
        workspaceName: "Shop",
        projects: [
          { name: "shop", root: "/work/shop", home: true },
          { name: "warehouse", root: "/work/warehouse", home: false },
        ],
        autonomy,
        agent,
        gated: true,
        workerMachines: "Example hosted server",
      });
    case "worker":
      return workerPrompt({
        feature: "mail-trigger",
        orchestratorTitle: "Orchestrator · Shop",
        alsoIn: [
          { project: "warehouse", path: "/work/warehouse-mail", branch: "feat/mail-trigger" },
        ],
        autonomy,
        agent,
        gated: true,
        ownMachine: true,
        sharedMachine: true,
      });
    case "plain":
      return plainPrompt({ agent }) ?? "";
  }
};

/** The longest system prompt a role gets, over every level and harness. */
const longestPrompt = (role: Role): number =>
  Math.max(
    ...AUTONOMIES.flatMap((autonomy) =>
      AGENTS.map((agent) => promptOf(role, autonomy, agent).length),
    ),
  );

describe.skipIf(!hasGit)("prompt size budget", () => {
  it.effect("keeps each role's system prompt and tool definitions within its limit", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      yield* withServer(
        world,
        Effect.gen(function* () {
          const registry = yield* AppToolRegistry;
          for (const role of ROLES) {
            // What a session lists of each tool: its name, description and input schema.
            const tools = registry
              .forThread("caller" as ThreadId, role)
              .reduce(
                (sum, tool) =>
                  sum +
                  tool.descriptor.name.length +
                  tool.descriptor.description.length +
                  JSON.stringify(listedInputSchema(Schema.toJsonSchemaDocument(tool.input).schema))
                    .length,
                0,
              );
            const prompt = longestPrompt(role);
            expect(
              prompt + tools,
              `${role}: prompt ${prompt} + tools ${tools} characters, over its limit of ${BUDGET[role]}`,
            ).toBeLessThanOrEqual(BUDGET[role]);
          }
        }),
      );
    }),
  );
});
