import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ProfileFallback } from "./profile-fallback.ts";
import {
  AgentKind,
  AwaitingMachine,
  ProfileCommands,
  PROFILE_CHARTER_MAX,
  ProfileAutonomy,
  ProfileConnectorServer,
  ProfileReplies,
  ReasoningVariant,
  runsWithoutCommands,
  type ThreadProfileBinding,
} from "./domain.ts";
import { HostId, ProfileId, ThreadId } from "./ids.ts";
import { AutomaticDreamThreshold, connectorEntryProblem } from "./workspaces.ts";

/** The most files a profile lays, its skills' own among them. */
export const PROFILE_FILES_MAX = 200;
/** The most a profile's files hold together, in UTF-8 bytes. */
export const PROFILE_FILES_MAX_BYTES = 1_000_000;
/** The most skills a profile carries. */
export const PROFILE_SKILLS_MAX = 50;
/** The most repositories a profile's workplace names. */
export const PROFILE_REPOSITORIES_MAX = 8;

/** A text file laid into the thread's folder: `path` is relative to it, with `/` between names. */
export const ProfileFile = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});
export type ProfileFile = typeof ProfileFile.Type;

/**
 * A skill, written where the thread's agent reads a folder's skills (`PROFILE_SKILLS_DIR`), so a
 * supplier needs no layout per agent. `body` is the skill's instructions, without front matter.
 */
export const ProfileSkill = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/)),
  description: Schema.String.check(Schema.isMaxLength(1024)),
  body: Schema.String,
  /** Further files of the skill, each `path` relative to the skill's own folder. */
  files: Schema.optionalKey(Schema.Array(ProfileFile)),
});
export type ProfileSkill = typeof ProfileSkill.Type;

const ProfileModelChoice = Schema.Struct({
  model: Schema.NonEmptyString,
  effort: Schema.optionalKey(ReasoningVariant),
});

/** What the thread runs on. */
export const ProfileModel = Schema.Struct({
  ...ProfileModelChoice.fields,
  /**
   * The gateway profile the model is served by, by its id here; absent runs on the agent's own
   * login. Named, never supplied: its address and key are this Gram's settings.
   */
  gatewayProfile: Schema.optionalKey(ProfileId),
  /**
   * Models to fall back to, in order (`ThreadProfileBinding.fallbacks`), each on the profile's
   * agent unless it names another.
   */
  fallbacks: Schema.optionalKey(Schema.Array(ProfileFallback)),
  /**
   * The other models the thread may be moved to, for a supplier whose deployment serves it only
   * some. Given, even empty, the thread's sessions run only `model`, `fallbacks` and these
   * (`ThreadProfileBinding.models`): its pickers offer no other, and a model change, a switch or a
   * fresh session onto another is refused. Absent: no limit.
   */
  choices: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
export type ProfileModel = typeof ProfileModel.Type;

/** One repository of a workplace. */
export const ProfileRepository = Schema.Struct({
  /** An https or ssh remote, with no credentials in it. */
  url: Schema.String.check(Schema.isMaxLength(512)),
  /** The branch, tag or commit the work starts from; absent is the remote's default branch. */
  ref: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(255))),
  /** The new branch the thread works on; absent, one is named for the thread. */
  branch: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(255))),
});
export type ProfileRepository = typeof ProfileRepository.Type;

/**
 * Where the thread works. `none` and `scratch` both get a new, empty folder of the thread's own,
 * since an agent session always has one: `none` says nothing in it is meant to be kept. With
 * `repositories` the first is the thread's folder and the rest sit beside it.
 */
export const ProfileWorkplace = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("scratch") }),
  Schema.Struct({
    kind: Schema.Literal("repositories"),
    repositories: Schema.Array(ProfileRepository),
  }),
]);
export type ProfileWorkplace = typeof ProfileWorkplace.Type;

/** The longest name a profile gives the workspace its orchestrator is started for. */
export const PROFILE_WORKSPACE_NAME_MAX = 120;

/**
 * What the thread is. `worker`, the default, works on its own. `orchestrator` is the orchestrator
 * of a workspace made for it, named here: the profile's charter is the orchestrator's, and every
 * worker it spawns in that workspace's folder gets a new folder of its own with the profile's
 * files, skills, MCP server and level (`docs/THREAD_PROFILES.md#an-orchestrator`).
 */
export const ProfileRole = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("worker") }),
  Schema.Struct({
    kind: Schema.Literal("orchestrator"),
    workspace: Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(PROFILE_WORKSPACE_NAME_MAX)),
      /**
       * Turns on automatic memory updates of the workspace, each once this many new items have
       * happened and 24 hours have passed since the last (`OrchestratorCharter.automaticDreamThreshold`,
       * `memoryUpdateRuleOf`), for a person to review. Absent: none starts by itself.
       */
      memoryUpdatesAfter: Schema.optionalKey(AutomaticDreamThreshold),
    }),
  }),
]);
export type ProfileRole = typeof ProfileRole.Type;

/** Whether `profile` starts the orchestrator of a workspace of its own. */
export const orchestratorProfile = (
  profile: Pick<ThreadProfile, "role">,
): profile is ThreadProfile & { readonly role: Extract<ProfileRole, { kind: "orchestrator" }> } =>
  profile.role?.kind === "orchestrator";

/** The most models a profile offers its orchestrator's workers. */
export const PROFILE_WORKER_MODELS_MAX = 100;

/** A model an orchestrator's workers may run on, and the agent it runs in. */
export const ProfileWorkerModel = Schema.Struct({
  agent: AgentKind,
  model: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  effort: Schema.optionalKey(ReasoningVariant),
});
export type ProfileWorkerModel = typeof ProfileWorkerModel.Type;

export const ThreadProfile = Schema.Struct({
  /** The shape's version. A profile of another version is refused, never guessed at. */
  version: Schema.Literal(1),
  /** The profile's name; the thread's title until it gets one of its own. */
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  /** What the profile was made from, opaque here (`ThreadProfileBinding.source`). */
  source: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String.check(Schema.isMaxLength(200)),
      version: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
    }),
  ),
  agent: AgentKind,
  /** Standing instructions, added to the agent's system prompt at every session open. */
  charter: Schema.String.check(Schema.isMaxLength(PROFILE_CHARTER_MAX)),
  /** Laid into the thread's folder before its first session opens. */
  files: Schema.optionalKey(Schema.Array(ProfileFile)),
  skills: Schema.optionalKey(Schema.Array(ProfileSkill)),
  model: ProfileModel,
  /**
   * The thread's MCP servers beside Gram's own: the one named, or none. Its sessions are held to
   * that whatever the agent is configured with where it runs.
   */
  connectors: Schema.Struct({ server: Schema.optionalKey(ProfileConnectorServer) }),
  /** Absent is `publish`. */
  autonomy: Schema.optionalKey(ProfileAutonomy),
  workplace: ProfileWorkplace,
  /** The first message; absent opens the thread's session and waits. */
  input: Schema.optionalKey(Schema.String),
  /** Absent is `worker`. */
  role: Schema.optionalKey(ProfileRole),
  /**
   * For an orchestrator: the models its workers may run on beside the profile's own, which stays
   * the default. They may be other agents' models, so one orchestrator can have workers of several
   * agents. Absent: its workers run on the profile's model alone.
   */
  workerModels: Schema.optionalKey(
    Schema.Array(ProfileWorkerModel).check(Schema.isMaxLength(PROFILE_WORKER_MODELS_MAX)),
  ),
  /** Absent: whatever the thread writes is its answer. */
  replies: Schema.optionalKey(ProfileReplies),
  /**
   * Nobody follows the thread, as when a program started it: a card left unanswered is declined
   * after a while, so its agent goes on without. Absent: a card waits for as long as it takes.
   */
  unattended: Schema.optionalKey(Schema.Literal(true)),
  /**
   * `none`: the thread's sessions run no commands, so its machine may be one other threads share,
   * each under a Linux user of its own. Only for an agent that can be held to it
   * (`runsWithoutCommands`), a workplace of `none` or `scratch`, and a worker. Absent: it may.
   */
  commands: Schema.optionalKey(ProfileCommands),
  /**
   * `none`: the thread has no part in its workspace's shared folder, neither the folder itself nor
   * the tools that read and change it, as for one that reads what strangers wrote. Absent: it has
   * the folder like any other.
   */
  sharedFolder: Schema.optionalKey(Schema.Literal("none")),
});
export type ThreadProfile = typeof ThreadProfile.Type;

/** Where each agent reads the skills of the folder it runs in, relative to that folder. */
export const PROFILE_SKILLS_DIR: Readonly<Record<AgentKind, string>> = {
  claude: ".claude/skills",
  codex: ".agents/skills",
  opencode: ".opencode/skills",
  grok: ".grok/skills",
  antigravity: ".agents/skills",
  copilot: ".github/skills",
};

const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;

const RESERVED_SERVER_NAMES: ReadonlySet<string> = new Set(["gram"]);

/**
 * Why `path` can't be laid, or `undefined`: a relative path of plain names that stays inside the
 * folder it is laid into and out of a repository's own `.git`.
 */
export const profilePathProblem = (path: string): string | undefined => {
  if (path === "" || path.length > 300) return "A file's path is 1 to 300 characters.";
  // oxlint-disable-next-line no-control-regex -- control characters are what it refuses
  if (/[\u0000-\u001f\u007f\\]/.test(path))
    return `${JSON.stringify(path)} has a backslash or a control character in it.`;
  if (/\p{Cf}/u.test(path)) return `${JSON.stringify(path)} has an invisible character in it.`;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path))
    return `${path} is absolute; a file's path is relative to the thread's folder.`;
  if (/[:<>"|?*]/.test(path)) return `${path} has one of : < > " | ? * in it.`;
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".."))
    return `${path} has an empty, "." or ".." name in it.`;
  if (segments.some((segment) => /^\s|[.\s]$/.test(segment)))
    return `${path} has a name that starts with a space or ends with a dot or a space.`;
  if (segments.some((segment) => WINDOWS_DEVICE.test(segment)))
    return `${path} has a name some systems keep for a device.`;
  if (segments.some((segment) => /^(?:\.git|git~\d+)$/i.test(segment)))
    return `${path} is inside a .git folder, which is the repository's own.`;
  return undefined;
};

const pathKey = (path: string): string => path.normalize("NFC").toLowerCase();

const skillDocument = (skill: ProfileSkill): string =>
  `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.body}${
    skill.body.endsWith("\n") ? "" : "\n"
  }`;

/**
 * Every file the profile lays, its skills written out for its agent: each skill's `SKILL.md` and
 * its other files under `PROFILE_SKILLS_DIR`, after the profile's own files.
 */
export const profileFilesOf = (
  profile: Pick<ThreadProfile, "agent" | "files" | "skills">,
): ReadonlyArray<ProfileFile> => [
  ...(profile.files ?? []),
  ...(profile.skills ?? []).flatMap((skill) => {
    const dir = `${PROFILE_SKILLS_DIR[profile.agent]}/${skill.name}`;
    return [
      { path: `${dir}/SKILL.md`, content: skillDocument(skill) },
      ...(skill.files ?? []).map((file) => ({ ...file, path: `${dir}/${file.path}` })),
    ];
  }),
];

const utf8 = new TextEncoder();

/**
 * What the schema can't say is wrong with a profile, each in a sentence; empty when it can be
 * applied. Checked before anything is made, so a profile that is refused leaves nothing behind.
 */
export const profileProblems = (profile: ThreadProfile): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const skills = profile.skills ?? [];
  if (skills.length > PROFILE_SKILLS_MAX)
    problems.push(`A profile carries at most ${PROFILE_SKILLS_MAX} skills.`);
  const names = new Set<string>();
  for (const skill of skills) {
    if (names.has(skill.name)) problems.push(`Two skills are named ${skill.name}.`);
    names.add(skill.name);
    if ((skill.files ?? []).some((file) => file.path.toLowerCase() === "skill.md"))
      problems.push(`The skill ${skill.name} has a file named SKILL.md; that is its body.`);
  }
  const files = profileFilesOf(profile);
  if (files.length > PROFILE_FILES_MAX)
    problems.push(`A profile lays at most ${PROFILE_FILES_MAX} files, its skills' among them.`);
  const paths = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    const problem = profilePathProblem(file.path);
    if (problem !== undefined) problems.push(problem);
    const key = pathKey(file.path);
    if (paths.has(key)) problems.push(`Two files are laid at ${file.path}.`);
    paths.add(key);
    bytes += utf8.encode(file.content).length;
  }
  for (const key of paths) {
    const parts = key.split("/");
    if (parts.slice(1).some((_, i) => paths.has(parts.slice(0, i + 1).join("/"))))
      problems.push(`${key} is inside a path another file is laid at.`);
  }
  if (bytes > PROFILE_FILES_MAX_BYTES)
    problems.push(`A profile's files hold at most ${PROFILE_FILES_MAX_BYTES} bytes together.`);
  const server = profile.connectors.server;
  if (server !== undefined) {
    if (RESERVED_SERVER_NAMES.has(server.name.toLowerCase()))
      problems.push(`An MCP server can't be named ${server.name}: that is Gram's own.`);
    const entry =
      /^https?:\/\//i.test(server.url) &&
      server.url === server.url.trim() &&
      URL.canParse(server.url)
        ? connectorEntryProblem(server.url)
        : "Give the MCP server's http or https address, and nothing around it.";
    if (entry !== undefined) problems.push(entry);
    else if (server.url.includes("*"))
      problems.push("An MCP server's address is one address, without a wildcard.");
  }
  if (profile.role?.kind === "orchestrator") {
    if (profile.role.workspace.name.trim() === "")
      problems.push("An orchestrator's profile names the workspace it orchestrates.");
    if (profile.workplace.kind === "repositories")
      problems.push(
        "An orchestrator's profile works in a folder of its own (none or scratch). Its workers are given repositories when it spawns them.",
      );
  }
  if (profile.workerModels !== undefined && profile.role?.kind !== "orchestrator")
    problems.push("Only an orchestrator's profile names models for workers (`workerModels`).");
  if (profile.commands === "none") {
    if (!runsWithoutCommands(profile.agent))
      problems.push(
        "Only Claude Code and Grok Build can be held to running no commands (`commands`).",
      );
    if (profile.workplace.kind === "repositories")
      problems.push(
        "A thread that runs no commands works in a folder of its own (none or scratch), not in repositories.",
      );
    if (profile.role?.kind === "orchestrator")
      problems.push("An orchestrator can't be held to running no commands (`commands`).");
  }
  if (profile.workplace.kind === "repositories") {
    const count = profile.workplace.repositories.length;
    if (count === 0 || count > PROFILE_REPOSITORIES_MAX)
      problems.push(`A workplace of repositories names 1 to ${PROFILE_REPOSITORIES_MAX} of them.`);
    for (const repository of profile.workplace.repositories) {
      for (const name of [repository.ref, repository.branch]) {
        if (name !== undefined && (name === "" || name.startsWith("-") || /[\s\0]/.test(name)))
          problems.push(`${JSON.stringify(name)} isn't a branch, tag or commit.`);
      }
    }
  }
  return problems;
};

const firstLines = (message: string) =>
  message.split("\n").slice(0, 3).join(" ").replace(/\s+/g, " ").trim();

/**
 * `value` as a profile, or why it isn't one. Strict: a key the shape doesn't name is refused
 * rather than dropped, so a supplier never believes something was applied that this version
 * doesn't know.
 */
export const decodeThreadProfile = (
  value: unknown,
):
  | { readonly ok: true; readonly profile: ThreadProfile }
  | { readonly ok: false; readonly problems: ReadonlyArray<string> } => {
  const decoded = Schema.decodeUnknownResult(ThreadProfile, { onExcessProperty: "error" })(value);
  if (Result.isFailure(decoded))
    return { ok: false, problems: [firstLines(decoded.failure.message)] };
  const problems = profileProblems(decoded.success);
  return problems.length === 0 ? { ok: true, profile: decoded.success } : { ok: false, problems };
};

/** What a thread started from `profile` keeps of it. */
export const profileBindingOf = (profile: ThreadProfile): ThreadProfileBinding => ({
  ...(profile.name === undefined ? {} : { name: profile.name }),
  ...(profile.source === undefined ? {} : { source: profile.source }),
  charter: profile.charter,
  ...(profile.autonomy === undefined ? {} : { autonomy: profile.autonomy }),
  ...(profile.connectors.server === undefined ? {} : { server: profile.connectors.server }),
  ...(profile.model.fallbacks === undefined || profile.model.fallbacks.length === 0
    ? {}
    : {
        fallbacks: profile.model.fallbacks.some((each) => each.agent !== undefined)
          ? profile.model.fallbacks.map((each) => ({ ...each, agent: each.agent ?? profile.agent }))
          : profile.model.fallbacks,
      }),
  ...(profile.model.choices === undefined
    ? {}
    : {
        models: [
          ...new Set(
            [
              profile.model.model,
              ...(profile.model.fallbacks ?? []).map((each) => each.model),
              ...profile.model.choices,
            ].map((id) => id.toLowerCase()),
          ),
        ],
      }),
  ...(profile.replies === undefined ? {} : { replies: profile.replies }),
  ...(profile.unattended === undefined ? {} : { unattended: profile.unattended }),
  ...(profile.commands === undefined ? {} : { commands: profile.commands }),
  ...(profile.sharedFolder === undefined ? {} : { sharedFolder: profile.sharedFolder }),
});

/**
 * Where a fronting platform's own service starts a thread from a profile, over HTTP rather than
 * the RPC: `POST`, with a `ProfileStartRequest` as JSON, answered with a `ProfileStartResponse`.
 * One of the hosted features; a person's sign-in never reaches it.
 */
export const PROFILE_START_PATH = "/threads/from-profile";

export const ProfileStartRequest = Schema.Struct({
  /** A `ThreadProfile`, decoded strictly by the server. */
  profile: Schema.Unknown,
  /** The caller's own id for the thread, a lowercase UUID: asked for again, the same thread. */
  threadId: ThreadId,
  /** The joined machine the thread goes on, by the id it was provisioned or joined with. */
  hostId: Schema.optionalKey(HostId),
  /**
   * `later`: the thread is made now and its machine named afterwards (`PROFILE_MOVE_PATH`), for a
   * caller that starts a machine for each thread and wants the thread shown while it boots. The
   * profile's `input` waits in the thread's queue. Only for a workplace of `none` or `scratch`,
   * and never with `hostId`. Absent: the thread is placed now, as ever.
   */
  machine: Schema.optionalKey(Schema.Literal("later")),
  /**
   * With `machine: "later"`: the id of the signed-in person the thread is started by, as the
   * fronting proxy states it. The first message is theirs (`MessageMetadata.sentBy`), and the
   * thread is theirs alone until it is placed.
   */
  startedBy: Schema.optionalKey(Schema.String),
  /**
   * The one person who may see the thread, by the subject fronted sign-in names them with
   * (`Thread.readableBy`): kept for good, and given to every thread it spawns. Asked for again
   * under the same `threadId`, it must be what the first start gave, or the start is refused.
   * Absent: the thread is everyone's to see.
   */
  readableBy: Schema.optionalKey(Schema.String),
  /**
   * With `readableBy`: who else may read the thread but never act on it (`Thread.readers`), by
   * their subjects, at most `THREAD_READERS_MAX`. Only the first start under a `threadId` sets
   * them; a repeat leaves them as they are, and `THREAD_READERS_PATH` changes them. Absent: its
   * person alone.
   */
  readers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ProfileStartRequest = typeof ProfileStartRequest.Type;

export const ProfileStartResponse = Schema.Struct({
  threadId: ThreadId,
  /** False when an earlier ask under the same id made the thread, and this one made nothing. */
  created: Schema.Boolean,
  /** True while the thread waits for its machine to be named; absent once it is on one. */
  awaitingMachine: Schema.optionalKey(Schema.Boolean),
  /** The subject the thread is readable by (`Thread.readableBy`), where it has one. */
  readableBy: Schema.optionalKey(Schema.String),
  /** Who else may read it (`Thread.readers`), where it has any. */
  readers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type ProfileStartResponse = typeof ProfileStartResponse.Type;

/** The most readers a thread has beside its person (`Thread.readers`). */
export const THREAD_READERS_MAX = 200;

/**
 * Where a fronting platform's own service sets who else may read a thread readable by one person
 * (`Thread.readers`): `POST`, with a `ThreadReadersRequest` as JSON, answered with a
 * `ThreadReadersResponse`. The set given replaces the one there, on the thread and on every thread
 * of its kind that came from it or works with it (the threads it spawned or forked, its
 * workspace's, open or closed), since they are all one person's. Refused for a thread without
 * `readableBy`, and for one that isn't there. One of the hosted features; a person's sign-in
 * never reaches it.
 */
export const THREAD_READERS_PATH = "/threads/readers";

export const ThreadReadersRequest = Schema.Struct({
  threadId: ThreadId,
  /**
   * Every reader beside the thread's person, by their subjects (printable, at most 128
   * characters), at most `THREAD_READERS_MAX`; empty: its person alone. The thread's own person
   * among them changes nothing.
   */
  readers: Schema.Array(Schema.String),
});
export type ThreadReadersRequest = typeof ThreadReadersRequest.Type;

export const ThreadReadersResponse = Schema.Struct({
  threadId: ThreadId,
  /** The readers it has now, sorted, without duplicates. */
  readers: Schema.Array(Schema.String),
  /** The threads that now have them: this one and those that came from it or work with it. */
  threadIds: Schema.Array(ThreadId),
});
export type ThreadReadersResponse = typeof ThreadReadersResponse.Type;

/**
 * Where a fronting platform's own service moves a thread started from a profile onto another joined
 * machine, when the machine it is on has gone away for good: `POST`, with a `ProfileMoveRequest` as
 * JSON, answered with a `ProfileMoveResponse`. Only a thread whose workplace is a folder of its own
 * (none or scratch) moves; one in repositories has work only its machine holds. One of the hosted
 * features; a person's sign-in never reaches it.
 */
export const PROFILE_MOVE_PATH = "/threads/move-to-machine";

/** The longest text a moved thread is told to carry its turn on with. */
export const PROFILE_CONTINUE_WITH_MAX = 2000;

export const ProfileMoveRequest = Schema.Struct({
  threadId: ThreadId,
  /** The joined machine the thread goes on, online now. */
  hostId: HostId,
  /**
   * The profile the thread was started from, for its files, which the thread doesn't keep: laid in
   * its new folder. What the thread keeps of it must be what this profile gives
   * (`profileBindingOf`), or nothing moves, but for `replaceProfile`. Absent: the new folder is
   * empty.
   */
  profile: Schema.optionalKey(Schema.Unknown),
  /**
   * The platform knows the thread's machine is gone for good (its compute was deleted), not away
   * for a while: whatever of the thread still counts as running there, a turn the machine took with
   * it, is ended as interrupted, and the thread moves. Absent: a thread at work stays.
   */
  lost: Schema.optionalKey(Schema.Boolean),
  /**
   * With `lost`, false leaves the turn the machine took with it to the thread's people, where the
   * deployment would carry it on: the platform has given up on that work.
   */
  continueTurn: Schema.optionalKey(Schema.Boolean),
  /**
   * The new machine already holds the thread's folder as the old one left it, put there by the
   * platform: what is in it stays, and only the profile's files it lacks are laid. Absent: the
   * folder is made again. Only for a thread in a folder of its own.
   */
  keepFolder: Schema.optionalKey(Schema.Boolean),
  /**
   * From now on `profile` is what the thread is held to, in place of the one it was started from:
   * a thread that ran no commands may run them on the new machine. Nothing else than its charter
   * and `commands` may differ, and commands are only ever given back.
   */
  replaceProfile: Schema.optionalKey(Schema.Boolean),
  /**
   * What the thread is told when the turn the old machine took with it is carried on, in place of
   * Gram's own words, which say the machine was lost.
   */
  continueWith: Schema.optionalKey(
    Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(PROFILE_CONTINUE_WITH_MAX)),
  ),
});
export type ProfileMoveRequest = typeof ProfileMoveRequest.Type;

export const ProfileMoveResponse = Schema.Struct({
  threadId: ThreadId,
  hostId: HostId,
  /** False when the thread was on that machine already, and this ask changed nothing. */
  moved: Schema.Boolean,
});
export type ProfileMoveResponse = typeof ProfileMoveResponse.Type;

/**
 * Where a fronting platform's own service says how the wait of a thread started before its machine
 * stands (`ProfileStartRequest.machine`): `POST`, with a `ProfileWaitRequest` as JSON, answered
 * with a `ProfileWaitResponse`. With `failed`, no machine is coming, and the thread says so in
 * that sentence; without it, the wait begins again (the platform is starting another machine).
 * Either way the thread's queue is kept, and naming a machine places the thread. One of the hosted
 * features; a person's sign-in never reaches it.
 */
export const PROFILE_WAIT_PATH = "/threads/machine-wait";

/** The longest sentence a failed wait is given. */
export const PROFILE_WAIT_MESSAGE_MAX = 500;

export const ProfileWaitRequest = Schema.Struct({
  threadId: ThreadId,
  /** Why no machine is coming, in a sentence for the person. Absent: the wait begins again. */
  failed: Schema.optionalKey(Schema.String),
});
export type ProfileWaitRequest = typeof ProfileWaitRequest.Type;

export const ProfileWaitResponse = Schema.Struct({
  threadId: ThreadId,
  /** The wait as it stands now. */
  awaitingMachine: AwaitingMachine,
});
export type ProfileWaitResponse = typeof ProfileWaitResponse.Type;
