import type { ComponentType, CSSProperties, ReactNode } from "react";

/** Where a slot's component is drawn, so it can fit the room it has. */
export type ShellPlacement = "sidebar" | "rail" | "titlebar" | "drawer";

/** What every component the embedding app supplies is given. */
export interface ShellSlotProps {
  readonly placement: ShellPlacement;
}

/** What a workspace's control may do with its threads' Waiting on you, as Gram's own strip would. */
export interface ShellWaiting {
  /**
   * Every open item of the workspace's threads that this window knows, as Gram has it now. Each is an
   * ask on your server too, by the same `askId`; one whose ask is late, or was settled before the
   * item was opened again, is only here.
   */
  readonly items: readonly ShellWaitingItem[];
  /**
   * What the thread the window is on (on Memory, the orchestrator's) resolved in the last day, on one
   * line that unfolds, each with Reopen. It draws nothing while there is none.
   */
  readonly Resolved: ComponentType;
}
export interface ShellWaitingItem {
  readonly askId: string;
  /** The asks it had before it was opened again. They have ended, also where your list still has one. */
  readonly endedAskIds: readonly string[];
  readonly threadId: string;
  /** The key of its card now, as the ask's `shown`. */
  readonly shown: string;
  readonly kind: "draft" | "review" | "decision" | "action";
  readonly title: string;
  readonly body?: string;
  readonly copy?: string;
  readonly link?: string;
  /** The signed-in person it waits on, where Gram knows one. */
  readonly person?: string;
  /** Epoch ms. */
  readonly createdAt: number;
  /** The text Copy copies: the item's own, or what its message quotes where it has none. */
  readonly copyText: () => Promise<string>;
  /** Takes it off as no longer making sense; its thread hears of it, with `note`. */
  readonly dismiss: (note?: string) => Promise<void>;
}

/** The workspace a `ShellWorkspaceAction` stands for, as the app knows it now. */
export interface ShellWorkspaceActionProps {
  /** `titlebar` beside the bar's other icons, `phone` where every target is 44 px. */
  readonly placement: "titlebar" | "phone";
  readonly workspace: { readonly id: string; readonly name: string };
  /** The ids of the workspace's threads that this window knows: its orchestrator's, its workers'. */
  readonly threads: readonly string[];
  /**
   * The names, as they registered, of the machines that run this workspace's threads and no other
   * thread this window knows.
   */
  readonly machines: readonly string[];
  readonly waiting: ShellWaiting;
}

/** An icon for a destination: any component that draws at the size its `className` sets. */
export type ShellIcon = ComponentType<{
  className?: string;
  "aria-hidden"?: boolean;
}>;

/** A page of the embedding app's, shown in the conversation's place with Gram's shell around it. */
export interface ShellRoute {
  /**
   * The page's path under the app, in the router's own form: `/govern/policies`, or
   * `/agents/$agentId` for a parameter. A path Gram has itself (`/settings`, `/t/…`) is refused.
   */
  readonly path: string;
  /**
   * The page's name. While the page is open the title bar says it where it otherwise names the
   * workspace and its views, and a phone's header says it as where you are.
   */
  readonly title?: string;
  readonly component: ComponentType<ShellPageProps>;
}

/** The page at the app's root (`/`), in place of Gram's own home and its first-run welcome. */
export interface ShellHome {
  /** Its name, said in the title bar and a phone's header as an added page's is. */
  readonly title?: string;
  readonly component: ComponentType<ShellPageProps>;
}

/**
 * The embedding app's own forms for starting work, in place of Gram's at `/new`, `/new-task` and
 * `/new-workspace`. `params.workspace` is the workspace it was opened from, if any. Gram's own is
 * shown for one left out, for what only it can take (a draft, an issue or a picked project handed
 * to it), and where `keeps` says so.
 */
export interface ShellNewForms {
  readonly thread?: ShellHome;
  readonly task?: ShellHome;
  readonly workspace?: ShellHome;
  /** Whether Gram's own form stays at this address: a path under the app and its query. */
  readonly keeps?: (pathname: string, search: string) => boolean;
}

/**
 * The frame of an app that draws its own navigation beside Gram and stays while Gram comes and goes.
 * Gram then draws no navigation and offers no search of its own: the title bar, the page and the
 * right panel are what it adds.
 */
export interface ShellFrame {
  /** How wide the app's navigation is beside Gram, in px; 0 while none shows. */
  readonly navigationWidth: number;
  /** What waits in the hidden navigation, in words ("Inbox 2"): a dot on the button that opens it. */
  readonly waiting?: string;
  /** Shows or hides the navigation: ⌘B, and the title bar's first button while none shows. */
  readonly onNavigation: () => void;
  /** Opens or closes the app's own search: ⌘K. */
  readonly onSearch: () => void;
}

export interface ShellPageProps {
  /** The path's parameters, by name. */
  readonly params: Readonly<Record<string, string>>;
}

/** The status a mark's dot shows, in one of Gram's status colours. */
export type ShellMarkStatus = "success" | "working" | "waiting" | "needs" | "idle" | "error";

/** A person's or an agent's mark, drawn in place of a destination's icon (the kit's `Avatar`). */
export type ShellMark = ShellMarkBase & ShellMarkStatusWords;

export interface ShellMarkBase {
  /** Whose mark it is, for its initials. Defaults to the row's `label`. */
  readonly name?: string;
  /** `round` for a person (the default), `square` for an agent or anything else. */
  readonly shape?: "round" | "square";
  /** Drawn in place of the initials. */
  readonly glyph?: ShellIcon;
  readonly initials?: string;
  readonly dimmed?: boolean;
  /** On the mark's tile, for a fill of your own. */
  readonly className?: string;
  readonly style?: CSSProperties;
}

/** A mark's status and its words, together: a dot never says its status by colour alone. */
export type ShellMarkStatusWords =
  | { readonly status?: undefined; readonly statusLabel?: undefined }
  | {
      readonly status: ShellMarkStatus;
      /** The status in words: said after the row's name to a screen reader, and the dot's hover. */
      readonly statusLabel: string;
    };

/** One destination in a navigation group. */
export interface ShellNavigationItem {
  /** Stable among the group's items. */
  readonly id: string;
  readonly label: string;
  /** A path under the app: one of `routes`, or one of Gram's own. */
  readonly to: string;
  readonly icon?: ShellIcon;
  /** A person's or an agent's mark with its status, in place of `icon`. */
  readonly mark?: ShellMark;
  /**
   * A number at the row's end, such as how many runs wait for review; on the compact sidebar's
   * tile, a dot. Left out or 0, nothing is drawn. Change it through `GramHandle.update`.
   */
  readonly count?: number;
  /**
   * Other paths at which the row is the current one, each with the pages under it: a row to the
   * page of every thread may name `/t` and `/new`, so it stays marked in a thread and on New task.
   * A row whose own `to` matches wins over one that only lists the path here.
   */
  readonly alsoAt?: readonly string[];
}

/**
 * Where a group is listed in the sidebar: `main` at the top of its list, under Needs you and
 * search and above the workspaces and threads, as the places you mostly work in; `foot` below
 * the threads and above History, with the places you go to now and then.
 */
export type ShellNavigationPlacement = "main" | "foot";

/** A set of destinations, listed in the sidebar, the phone's drawer, the compact sidebar and the palette. */
export interface ShellNavigationGroup {
  /** Stable among the groups. */
  readonly id: string;
  /**
   * The group's heading: "Govern". Left out, its rows stand under no heading, and the palette and
   * the compact sidebar's tiles name them alone.
   */
  readonly label?: string;
  /**
   * A page the heading opens, a path under the app as an item's `to` is. A collapsible group's
   * heading then opens it, and its chevron alone opens and closes the rows. The heading is marked
   * current while the window is at exactly that path. Only a group with a `label` can have one;
   * the compact sidebar and the palette reach the page only through a row that goes there too.
   */
  readonly to?: string;
  /** Defaults to `foot`. Groups keep their order within each placement. */
  readonly placement?: ShellNavigationPlacement;
  /**
   * The heading opens and closes the group's rows, in the open sidebar and a phone's menu. Only a
   * group with a `label` can be; the compact sidebar and the palette list its rows either way.
   * Closed, the group still shows the row the window is at, and its heading says the sum of its
   * hidden rows' counts. Off by default.
   */
  readonly collapsible?: boolean;
  /**
   * Whether a collapsible group starts closed. Once the person opens or closes it, their choice is
   * kept on this device, by the group's `id`, and this applies only to a group they have not
   * touched.
   */
  readonly collapsed?: boolean;
  readonly items: readonly ShellNavigationItem[];
}

/**
 * What needs someone, as the embedding app counts it, in place of Gram's own Needs you count: the
 * sidebar's pill, the compact strip's tile and the title bar's Inbox say it.
 */
export interface ShellAttention {
  /** How many things need someone. At 0 the pill hides and the tile and Inbox show no dot. */
  readonly count: number;
  /** The pill's words, short: "3 need you" when left out. */
  readonly label?: string;
  /** Where a click goes: a path under the app. */
  readonly to?: string;
  /** Called on a click instead, when there is no `to`. With neither, Gram's Inbox opens. */
  readonly onOpen?: () => void;
}

/**
 * How the open sidebar is drawn.
 *
 * - `standard`: Gram's own: edge to edge, compact rows, the current row filled, Hide and Compact
 *   at its head and History and Settings at its foot.
 * - `roomy`: Gram's surface, edge to edge, with group headings in small capitals with air
 *   above them; taller rows with larger icons and stronger labels; the current row marked by a
 *   solid tile behind its icon and a bold label; search's shortcut as keycaps; and at the foot,
 *   History, Settings, the account and Collapse as labelled rows in place of the head's toggles.
 *
 * The compact strip keeps its own shape in either. A phone's drawer keeps Gram's in `standard`; in
 * `roomy` it is a plain menu: the header large at its head (placement `drawer`) beside a round
 * search, the switcher (placement `drawer`) under it, the `main` groups as large rows, and at its
 * foot the account (placement `drawer`, a round avatar in a button that names the person and
 * Settings, opening a sheet with the `foot` groups, History, Settings and the theme) and one New
 * pill. The phone's header is then round buttons
 * either side of the page's name, with the menu's button dotted while a destination counts above 0.
 */
export type ShellSidebarLook = "standard" | "roomy";

/** The open sidebar's look and the two places in it the embedding app may fill. */
export interface ShellSidebar {
  /** Defaults to `standard`. */
  readonly look?: ShellSidebarLook;
  /**
   * The sidebar's head: a brand mark and name, say. It takes the head's room, with Gram's New
   * beside it; in the `standard` look it is a row of its own under the head's toggles.
   */
  readonly header?: ComponentType<ShellSlotProps>;
  /**
   * The person signed in: an avatar, a name and one line, drawn at the sidebar's foot (above
   * Collapse in the `roomy` look). A phone's drawer has it at its foot too. The compact strip
   * draws it at its foot with `placement: "rail"`, in a tile's room: an avatar alone, say, that
   * opens the same menu.
   */
  readonly account?: ComponentType<ShellSlotProps>;
  /**
   * The person's name as a phone's menu says it beside their avatar, over the word Settings: keep
   * it short, a first name. Left out, the button says Settings alone. Only the `roomy` look's
   * phone menu reads it.
   */
  readonly accountName?: string;
  /**
   * Whether resting the pointer on the compact strip opens the sidebar over the page beside it.
   * Defaults to true. Off, only the strip's Expand sidebar tile (or the keyboard) opens it, and it
   * then stays open as the person left it.
   */
  readonly peek?: boolean;
  /**
   * Where the workspace switcher sits. `sidebar` (the default) is at the sidebar's head, the
   * compact strip's and a phone's menu, and in the title bar while no sidebar shows. `titlebar`
   * keeps it out of the navigation and draws it at the start of the title bar always (placement
   * `titlebar`), as a short label of the current workspace: put the full switcher on a page of
   * your own in `settings.pages`, and have the label lead there.
   */
  readonly switcher?: "sidebar" | "titlebar";
}

/**
 * Where the right panel (Diff, PR, Files, Terminal and its other tabs) and its title-bar toggle are
 * offered.
 *
 * - `shown`: on every page, as Gram on its own.
 * - `code`: only on a thread that works in a git repository, a worktree or a checkout, and on an
 *   orchestrator, where the pane lists its workers and opens each with its own Changes, PR,
 *   Terminal and Files. An orchestrator outside a repository gets its workers alone: none of its
 *   own Diff, Files or Terminal. On any other page (another thread with no repository, `/threads`,
 *   the home page, the embedding app's own pages) neither the panel nor its toggle shows, and its
 *   key and palette commands are left out.
 */
export type ShellPanel = "shown" | "code";

/**
 * Gram's page of every thread (`/threads`), as the embedding app words it: an app whose threads
 * are conversations with its agents may call the page "Chat" and its button "New chat".
 */
/**
 * Machines the server's deployment starts on demand, one person's each (`GRAM_HOST_PROVIDER_URL`):
 * what the app calls one where a person starts theirs.
 */
export interface ShellMachines {
  /** The word for one, lower case: "machine" when left out, such as "sandbox". */
  readonly noun?: string;
  /**
   * Short lines the start card lists about one, in the deployment's own terms: how long it waits
   * before it stops, how long its files are kept, what it costs. None when left out.
   */
  readonly facts?: readonly string[];
  /**
   * Which repositories one may use: `chosen` (the default) asks the person to pick them as they
   * start it; `theirs` is any they can reach, as them, so the start card asks nothing and starts
   * it at once.
   */
  readonly repositories?: "chosen" | "theirs";
  /**
   * Who merges pull requests here: `person` where the deployment refuses every merge an agent
   * asks for (it lets one push branches and open pull requests, never merge), so the autonomy
   * levels say merging stays the person's instead of promising a merge that would be refused.
   * `agent` when left out, as on Gram's own: a level decides.
   */
  readonly merges?: "agent" | "person";
  /**
   * Asks whoever starts the machines for another, for a thread that was started before its machine
   * and got none (`Thread.awaitingMachine.failed`): the thread's Try again calls it. Gram starts no
   * machine and its page can't begin the wait again itself, so the app's own service does both:
   * `POST /threads/machine-wait` with the thread's id alone, then a machine, then its naming. Resolve
   * once asked; the thread then reads as starting again. A rejection's message is shown under the
   * failure, which stays. Left out, the failure has no Try again and says to start the thread
   * again.
   */
  readonly startAgain?: (request: { readonly threadId: string }) => void | Promise<void>;
}

/**
 * The prompt box's model list as the embedding app narrows it: for a deployment whose own rules,
 * or a person's own accounts, leave only some of what an agent lists usable. It only narrows what
 * is offered; the deployment still has to refuse a model it does not allow.
 */
/** The agents whose models the prompt box lists. */
export type ShellAgent = "claude" | "codex" | "opencode" | "grok" | "antigravity" | "copilot";

/** One model the prompt box lists, as the embedding app's `ShellModels.offered` is given it. */
export interface ShellModelChoice {
  readonly agent: ShellAgent;
  /** The id the agent lists it by: an alias such as `opus`, or a pinned id. */
  readonly id: string;
  /**
   * The pinned model id it runs, by Gram's model catalogue (`resolveModel`): the row's own
   * `resolvedId`, the id a Claude alias's name says it runs, or a pinned row's id. Absent when the
   * catalogue cannot tell, such as the CLI's `default` with no version in its name: an app that
   * allows only some models should not offer one it cannot place.
   */
  readonly runs?: string;
  /** The gateway profile it goes through; absent for the agent's own account. */
  readonly profile?: string;
}

/** One model the deployment serves an agent (`ShellModels.listed`). */
export interface ShellListedModel {
  /** The pinned id the agent is asked for: `claude-sonnet-5-6`. */
  readonly id: string;
  /** Its name in the list; Gram's own reading of the id when left out ("Sonnet 5.6"). */
  readonly name?: string;
}

/**
 * The prompt box's model list as the embedding app narrows it: for a deployment whose own rules,
 * or a person's own accounts, leave only some of what an agent lists usable. It narrows what a new
 * draft offers and picks; a thread's own composer and a saved setting still show the model they
 * have. It only narrows: the deployment still has to refuse a model it does not allow.
 */
export interface ShellModels {
  /**
   * Whether a listed model is offered. Every listed model is when left out, and when it throws. A
   * draft whose model is not offered moves to one that is.
   */
  readonly offered?: (model: ShellModelChoice) => boolean;
  /**
   * The models the deployment serves each agent, the default first, for when the agent cannot say
   * which it offers (its listing fails, as on a machine whose agent is set up for another
   * provider). Gram lists these in its place, by their pinned ids, so a thread on `claude-sonnet-5-6`
   * shows as that row and is never listed twice. The agent's own list wins whenever it answers.
   */
  readonly listed?: Partial<Record<ShellAgent, readonly ShellListedModel[]>>;
  /**
   * What the Model row says when the agent has no model to pick: none is offered, or the list could
   * not be read. Other agents' models stay pickable beside it. Given for each agent, it names that
   * agent's own cause (no account for it, or the rules); Gram's own words for an agent it gives
   * nothing for. Gram's own words, and only them, when left out.
   */
  readonly none?: ShellModelsNone | ((agent: ShellAgent) => ShellModelsNone | undefined);
  /**
   * Who pays for a model the list offers, in a few words, shown under its row: "Your Claude
   * plan", "The organisation's OpenRouter key". Nothing is shown for a row it gives nothing for,
   * and when it throws.
   */
  readonly paidBy?: (model: ShellModelChoice) => string | undefined;
}

/** The Model row's words when an agent has nothing to pick (`ShellModels.none`). */
export interface ShellModelsNone {
  /** One short sentence: "Connect a Claude account to pick a model." */
  readonly text: string;
  /** Where it is put right: a path under the app, one of `routes` or one of Gram's own. */
  readonly action?: { readonly label: string; readonly to: string };
}

/** A place of the embedding app's own, and the threads that open in it. */
export interface ShellThreadPlace {
  /** What the place is called: "Chat". */
  readonly name: string;
  /** Where a thread opens in it, under the app, with `$threadId` for the thread's id. */
  readonly path: string;
  readonly ids: readonly string[];
  /**
   * The place's own page, under the app: a thread of it opened in Gram has the place as the start
   * of the title bar's path, linking here, in place of the page of every thread.
   */
  readonly list?: string;
  /** Its threads' header leaves out the machine and folder they run in: the app says where. */
  readonly machine?: "shown" | "hidden";
}

export interface ShellThreadsPage {
  /**
   * A page of the embedding app's own (one of `routes`) in place of this one: `/threads`, the title
   * bar's way back and the palette's command lead to it. Gram's own page when left out.
   */
  readonly at?: string;
  /**
   * The page's name: its heading, the title bar, a phone's header and the palette's command.
   * "Threads" when left out.
   */
  readonly title?: string;
  /**
   * The words on the page's button. Given, the button starts a chat (Gram's New form on Chat);
   * left out it is Gram's "New task", which opens the form on the choice used last.
   */
  readonly newLabel?: string;
  /**
   * The words under each row for what kind of thread it is, for an app whose people do not speak
   * of orchestrators and workers. Each is Gram's own word when left out.
   */
  readonly kinds?: ShellThreadKinds;
  /**
   * Threads the page leaves out, by id: ones the embedding app lists in a place of its own (its
   * own assistant's conversations, say), so they are not listed twice or under the wrong name.
   * Each still opens at its address. Every thread is listed when left out.
   */
  readonly elsewhere?: readonly string[];
  /**
   * Places of the embedding app's own that some threads open in: "Chat" at `/chat/$threadId`, for
   * its assistant's conversations. A message such a thread sent to another says the place beside
   * its sender, and opens the sender there in place of its page here.
   */
  readonly places?: readonly ShellThreadPlace[];
  /** The New form's Who does it, worded by the app. Gram's two choices in its own words when left out. */
  readonly newForm?: ShellNewForm;
  /**
   * How the title bar starts on a thread and the New form. `path` draws a path from this
   * page (its `title`, a link back to it), then the workspace, still its switcher, then the
   * thread; a workspace's orchestrator and Memory are two buttons beside it, and the New form names
   * itself. For an app whose own pages say where they are that way, and that has a Chat of its
   * own. `views`, the default, is Gram's workspace switcher.
   */
  readonly bar?: "views" | "path";
  /**
   * Given, the page opens on a list of the workspaces in place of every thread, in the embedding
   * app's word for one: each workspace's repositories, what waits on you, what runs, its open pull
   * requests and its autonomy, with a task for it, its work, its settings and its pause beside
   * them. The threads are one click away, on a switch in the page's head that counts both, and the
   * head gains a button that starts a workspace. For an app whose people start from a workspace.
   * Left out, the page lists the threads alone, as Gram's own does.
   */
  readonly workspaces?: ShellThreadsWorkspaces;
}

/** The list of workspaces on the page of every thread, in the embedding app's word for one. */
export interface ShellThreadsWorkspaces {
  /**
   * One workspace: "Project". It words the button that starts one, the empty list, and the form
   * that makes one: its heading, its step in the title bar, the task form's target picker and the
   * palette's command.
   */
  readonly noun: string;
  /** More than one: "Projects". The list's name on the page's switch. */
  readonly plural: string;
}

/** One of the New form's Who does it choices, in the embedding app's words. */
export interface ShellNewChoice {
  /** The choice's name: "Orchestrator". */
  readonly label: string;
  /** What comes of it, in one sentence under the name. Gram's own sentence when left out. */
  readonly line?: string;
  /** The words on the form's button with this choice picked: "Send to the orchestrator". */
  readonly start?: string;
}

/** The New form's Who does it, an orchestrator or one agent, as an embedding app words it. */
export interface ShellNewForm {
  /** The orchestrator's choice (Gram's "Team"). */
  readonly team?: ShellNewChoice;
  /** The choice of one agent in no workspace (Gram's "Chat"); its name wins over `kinds.solo` there. */
  readonly solo?: ShellNewChoice;
}

/** The page of every thread's words for a thread's kind. */
export interface ShellThreadKinds {
  /**
   * A thread in no workspace: "Solo" when left out. Given, it also names that choice in the New
   * form (Gram's "Chat") and a solo thread's header, so an app with a Chat of its own has one word
   * for it.
   */
  readonly solo?: string;
  /** A workspace's orchestrator: "Orchestrator" when left out. */
  readonly orchestrator?: string;
  /** A thread an orchestrator started, alone or before "of <its orchestrator>": "Worker". */
  readonly worker?: string;
  /**
   * The list of a workspace's work, "Work" when left out: its place on the right, the way back to
   * it from one piece of work, its switcher and its empty state.
   */
  readonly workers?: string;
}

/**
 * New, in the sidebar's head and a phone menu's foot, as one plain button of the embedding app's
 * in place of Gram's menu of Team and Chat: for an app where what a person mostly starts is
 * something of its own. Gram's New form stays reachable from the threads page, the palette and its
 * shortcuts.
 */
export interface ShellNewEntry {
  /** The button's words and its name for a screen reader: "New agent". */
  readonly label: string;
  /** Where it goes: a path under the app, one of `routes` or one of Gram's own. */
  readonly to: string;
}

/** What a tool call's card of the embedding app's is given. */
export interface ShellToolCardProps {
  /** The tool's name as the agent called it, such as `mcp__acme__create_order`. */
  readonly name: string;
  /** What the agent passed, as it parsed. */
  readonly input: unknown;
  /** What the tool answered. A tool that answers JSON as text is given the parsed value. */
  readonly output: unknown;
}

/**
 * A card of the embedding app's under a tool call's row in a thread, once the call has answered:
 * for a tool of the app's own whose answer is one of its things (an order, a ticket, a document),
 * shown as that thing with its own links and buttons. Gram's row stays above it, so what was
 * called and with what can still be read. A card that has nothing to show returns null.
 */
export interface ShellToolCard {
  /**
   * The tools it is for: a name, or a pattern where `*` stands for any run of characters
   * (`mcp__*__create_order`). The first card in the list that matches is used.
   */
  readonly tool: string;
  readonly component: ComponentType<ShellToolCardProps>;
}

/** What the browser tab's title is made from. */
export interface ShellDocumentPage {
  /**
   * The name of the page the window is on, as the title bar says it: an added page's, the home's,
   * or the page of every thread's; "Settings" on any Settings page; a thread's title on its page.
   * Undefined on Gram's other pages.
   */
  readonly name: string | undefined;
  /** How many things need the person, by Gram's own count of its threads: 0 when nothing does. */
  readonly needsYou: number;
}

/** The browser tab, as the embedding app names it. */
export interface ShellDocument {
  /**
   * The tab's whole title, written again whenever the page or the count changes: "(1) Gram" when
   * left out, as on Gram's own.
   */
  readonly title?: (page: ShellDocumentPage) => string;
}

/** A repository the embedding app offers to clone. */
export interface ShellRepository {
  /** `owner/name`, as typed into the field when it is chosen. */
  readonly fullName: string;
  readonly private?: boolean;
}

/** One page of the repositories the embedding app offers, for a search. */
export interface ShellRepositoryPage {
  readonly repositories: readonly ShellRepository[];
  /** Asks for the next page of the same search; absent on the last. */
  readonly next?: string;
  /** The person's own account: its repositories are listed first, the organisations' after. */
  readonly account?: string;
  /**
   * A line under the list: why some repositories may be missing, with where to change that,
   * opened in a new tab.
   */
  readonly notice?: {
    readonly text: string;
    readonly link?: { readonly label: string; readonly href: string };
  };
}

/** One thing a workspace's agents may or may not do in a repository, as the embedding app has it. */
export interface ShellRepositoryAbility {
  readonly allowed: boolean;
  /**
   * A few words for the table's cell: "Its own branches", "No: the app can only read", or "—"
   * where the question doesn't arise (no pull request without a push), drawn without a mark.
   */
  readonly text: string;
  /** Why, in a sentence, where it is not allowed; shown on the cell's hover and to a screen reader. */
  readonly detail?: string;
}

/** What a new workspace's agents can do in one of its GitHub repositories. */
export interface ShellRepositoryAccess {
  /** `owner/name`, as asked. */
  readonly fullName: string;
  /** Pushing a branch. */
  readonly push: ShellRepositoryAbility;
  /** Opening a pull request. */
  readonly pullRequest: ShellRepositoryAbility;
  /** Merging one: "You, on GitHub" where a person always does. */
  readonly merge: ShellRepositoryAbility;
  /**
   * The checks that must pass before a pull request merges: empty when none are required, absent
   * when the app couldn't tell, which the form says rather than claim none.
   */
  readonly checks?: readonly string[];
  /** Where to let the agents do more there, opened in a new tab. */
  readonly fix?: { readonly label: string; readonly href: string };
}

/** What the agents can do in the repositories asked about, with a line about all of them. */
export interface ShellRepositoryAccessPage {
  /** One for each repository the app could say anything about, in any order. */
  readonly repositories: readonly ShellRepositoryAccess[];
  /** Under the table: what holds in every repository ("Never main or release/*"), or why it's empty. */
  readonly note?: string;
  readonly link?: { readonly label: string; readonly href: string };
}

/**
 * Where the repositories offered in "Add repository" come from, in place of the server's own
 * `gh` listing: asked as the person types, a page at a time. A rejection's message is shown in
 * the list. Typing any other `owner/repo` or URL still clones it.
 */
export interface ShellRepositories {
  readonly list: (request: {
    readonly query: string;
    readonly cursor?: string;
    readonly signal: AbortSignal;
  }) => Promise<ShellRepositoryPage>;
  /**
   * What the agents of a new workspace can do in its repositories that are on GitHub: push,
   * open and merge pull requests, and the checks that gate a merge. Asked with the `owner/name` of
   * each picked repository whenever the picks change; the New form shows the answer under its
   * autonomy, and a rejection's message in its place. Left out, the form shows nothing of it.
   */
  readonly access?: (request: {
    readonly repositories: readonly string[];
    readonly signal: AbortSignal;
  }) => Promise<ShellRepositoryAccessPage>;
}

/** One environment a workspace's machine may start in, as the embedding app offers it. */
export interface ShellEnvironment {
  /** The app's id for it, kept on the workspace (`Workspace.environment`). */
  readonly id: string;
  readonly label: string;
  /** What it is, in a few words: "Open internet · node 22, pnpm". */
  readonly detail?: string;
}

/** The environments one person may pick for a workspace's machine, and the one it gets by default. */
export interface ShellEnvironmentList {
  readonly environments: readonly ShellEnvironment[];
  /** What a workspace that names none starts in: one of `environments`. */
  readonly default: string;
  /** Where they are made and changed, opened in the app. */
  readonly manage?: { readonly label: string; readonly to: string };
}

/**
 * The environments a workspace's machine may start in, where the embedding app offers a choice:
 * New and a workspace's settings show a field for it, and the pick is kept on the workspace.
 * Left out, neither shows one. A rejection's message is shown in the field's place.
 */
export interface ShellEnvironments {
  readonly list: (request: { readonly signal: AbortSignal }) => Promise<ShellEnvironmentList>;
}

/** One page of the embedding app's own in Settings, at `/settings/<id>`. */
export interface ShellSettingsPage {
  /** Lower-case words and dashes; its path is `/settings/<id>`. It may not be one of Gram's. */
  readonly id: string;
  /** Its name in Settings' list and as its heading. */
  readonly label: string;
  readonly icon: ShellIcon;
  /** One line under the heading on what the page is for; Settings search reads it too. */
  readonly description: string;
  /** Words Settings search finds the page by, beyond its label and description. */
  readonly keywords?: readonly string[];
  readonly component: ComponentType;
}

/**
 * A group of the embedding app's own settings on one of Gram's pages, after Gram's own groups:
 * its title, one sentence on what it is for, then its rows.
 */
export interface ShellSettingsSection {
  /** Lower-case words and dashes, unique on its page. */
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** Words Settings search finds it by, beyond its label and description. */
  readonly keywords?: readonly string[];
  readonly component: ComponentType;
}

/**
 * Settings as the embedding app has it: its own pages first, then those of Gram's it keeps. Gram's
 * pages are about the computer it runs on (agent CLIs, machines, the terminal, updates); a hosted
 * app keeps the ones that still mean something to the person in front of it.
 *
 * A page left out is gone from Settings' list, its search and the menus that link to it, and its
 * address opens Settings' first page. Leaving out `usage` also takes the title bar's usage meter
 * away; leaving out `general` puts its Sending setting on Keyboard. On a hosted server Keyboard
 * leaves out `keybindings.json`, which is a file on the server.
 */
export interface ShellSettings {
  /**
   * Gram's pages to keep, by id, in Gram's own order: `general`, `agents`, `ai-helpers`,
   * `connectors`, `gateways`, `usage`, `workspaces`, `routines`, `review-bots`, `storage`,
   * `machines`, `phones`, `appearance`, `terminal`, `notifications`, `keyboard`, `voice-input`,
   * `about`, `diagnostics`, `help`. A page that opens from another (`terminal` from `appearance`)
   * stays only with it. Left out, every page stays.
   */
  readonly gram?: readonly string[];
  /** The app's own pages, listed before Gram's. */
  readonly pages?: readonly ShellSettingsPage[];
  /** The app's own groups on Appearance, after Gram's, for how its own things look to a person. */
  readonly appearance?: readonly ShellSettingsSection[];
}

/**
 * Dictation in an app whose pages some people see in its own desktop app, which gives the page a
 * speech process (`window.gramHostedSite.speech`), and others in a browser, which has none.
 */
export interface ShellVoice {
  /** The desktop app's name, as in "Microphone access is off for <app>." */
  readonly app: string;
  /**
   * What Settings → Voice says, in place of its rows, where the window has no speech process: one
   * or two sentences on where dictation is. The prompt box has no microphone button there.
   */
  readonly elsewhere: string;
  /**
   * What Settings says of "Use this project's names", in place of Gram's own words: which of the
   * app's boxes know a thread's project, and where its names are read.
   */
  readonly projectNames?: string;
}

/**
 * The answers to a permission ask as the embedding app words them, for an app whose own asks are
 * answered in other words than Gram's "Allow once" and "Deny". On a thread's card each key then
 * goes to its button, which Enter presses, and "Always allow" is in a menu beside the two.
 */
export interface ShellApprovals {
  readonly allow: ShellApprovalAnswer;
  readonly deny: ShellApprovalAnswer;
}

export interface ShellApprovalAnswer {
  /** On the button: "Approve". */
  readonly label: string;
  /** On the line that stays once it is answered: "Approved". */
  readonly done: string;
  /** The key, as `keybindings.json` writes it: "a". A person's own binding still wins. */
  readonly keys: string;
}

/** Dictation into a prompt box of the embedding app's own (`@gram/web/dictation`). */
export interface PromptDictationProps {
  /** The box: a text area, best inside a form, whose Enter and submit finish a dictation first. */
  readonly field: { readonly current: HTMLTextAreaElement | null };
  /** What is in it, and how it is set where the browser can't type into it. */
  readonly value: string;
  readonly onValue: (value: string) => void;
  /** Where the words being heard and what dictation has to say are drawn; nowhere while null. */
  readonly under: HTMLElement | null;
  /** As the app is mounted with; keep it the same object between renders. */
  readonly voice: ShellVoice;
}

/** A thread's terminals on a page of the embedding app's own (`@gram/web/terminal`). */
export interface ThreadTerminalProps {
  readonly threadId: string;
  /** The server the thread is on, as the app is mounted with, or `"mock"` for previews. */
  readonly server: GramServer | "mock";
}

/** What a person writes to a thread's side chat: the words, and the passage they are about. */
export interface ThreadSideDraft {
  readonly text: string;
  readonly about?: string | undefined;
}

/** A question the page holds for a thread's side chat, by an id of the page's own. */
export interface ThreadSideQuestion extends ThreadSideDraft {
  readonly id: string;
}

/** A thread's side chat on a page of the embedding app's own (`@gram/web/thread-panes`). */
export interface ThreadSideChatProps extends ThreadTerminalProps {
  /**
   * Asked in turn once the side chat is open and no answer is under way: what the person wrote while
   * the thread's machine started, or somewhere else on the page. All are shown. One id is asked once.
   */
  readonly waiting?: readonly ThreadSideQuestion[] | undefined;
  /**
   * Told as the first of `waiting` is sent, so the page can drop it. One that doesn't arrive goes
   * back into the draft, with why.
   */
  readonly onAsked?: (id: string) => void;
  /** Takes one of `waiting` back into the draft ("Take back"). Not offered when left out. */
  readonly onTakeBack?: ((question: ThreadSideQuestion) => void) | undefined;
  /** Puts an answer, quoted, in the page's own prompt box ("Add to thread"). */
  readonly onAdd: (text: string) => void;
  /** The question being written, for a page that keeps it itself. The app's own copy without it. */
  readonly draft?: ThreadSideDraft | undefined;
  readonly onDraft?: (draft: ThreadSideDraft) => void;
  /** Shown under the progress until it is open, such as a box to write the first question in. */
  readonly meanwhile?: ReactNode;
}

/** What the person did in a page's own list of the files, for `ThreadFiles` to carry on from. */
export interface FilesCarriedOver {
  readonly filter: string;
  /** The cursor was in the filter. */
  readonly focused: boolean;
  /** The folders that were open, named as in `ThreadFilesProps.open`. */
  readonly folders: readonly string[];
}

/** The files of a thread's checkouts on a page of the embedding app's own (`@gram/web/thread-panes`). */
export interface ThreadFilesProps extends ThreadTerminalProps {
  /**
   * Opens this file or folder: relative to the thread's checkout, or for one in another of its
   * repositories after that repository's name (`web/src/app.ts`, `acme/web/src/app.ts`). A file
   * opens at a line with `:3` after it. A new `id` opens it again.
   */
  readonly open?: { readonly id: string; readonly path: string } | undefined;
  /**
   * Takes the mention of the file shown, to put among the words of the page's own prompt box:
   * `@src/app.ts`, in quotes where the path has a space, absolute for a file of another repository.
   * Not offered when left out.
   */
  readonly onMention?: ((mention: string) => void) | undefined;
  /**
   * Told once the files are shown, for a page that shows a list of its own until then: it takes
   * that list away, and gives what the person did there.
   */
  readonly onShown?: (() => FilesCarriedOver | undefined) | undefined;
  /** What Try again does where the files can't be read, such as starting the thread's machine. */
  readonly onAgain?: (() => void) | undefined;
}

/**
 * A message a person sends or steers into a thread (with its prompt box, or a card's button), as
 * Gram offers it to the embedding app before its own server (`ShellMessages`).
 */
export interface ShellMessage {
  readonly threadId: string;
  readonly text: string;
  /** `queue` for a send, `steer` into the running turn, `interrupt` to stop it and answer this. */
  readonly mode: "queue" | "steer" | "interrupt";
  /** How many files the person attached. An app that carries none refuses a message with any. */
  readonly files: number;
  /**
   * What the message is known by, the same each time it is sent again after a lost answer: an app
   * that hands it on as the message's key delivers it once, and Gram knows its copy in the thread
   * by it. Absent for a message a button sends.
   */
  readonly id?: string;
}

/** What an app that carries a message can tell Gram of it as it goes. */
export interface ShellMessageNote {
  /**
   * The key the message reaches the thread's server under, where it isn't its `id`, or `undefined`
   * where the app can't say which; tell it first.
   */
  readonly arrivesAs: (id: string | undefined) => void;
}

/**
 * Messages the embedding app carries to a thread itself, for a thread its server takes only from
 * the app: one whose machine was started for a subject no person signs in as, which the app sends
 * as after its own checks.
 */
export interface ShellMessages {
  /**
   * Offered each message a person writes, before Gram's server. Answer `{ queued }` once the app
   * has taken it to the thread (`queued` when it waits behind a running turn), or `undefined` to
   * leave it to Gram's server, as without the option. A rejection's message is shown where Gram's
   * own refusal would be. The message is shown at once, as being sent, until the
   * thread's feed has it. A notice, or a message another thread sent, is never offered.
   */
  readonly send: (
    message: ShellMessage,
    note: ShellMessageNote,
  ) => Promise<{ readonly queued: boolean } | undefined>;
  /**
   * Offered each Stop a person clicks on a thread's turn, before Gram's server. Answer `true` once
   * the app has stopped it, or `undefined` to leave it to Gram's server. A rejection's message is
   * shown where Gram's own refusal would be.
   */
  readonly stop?: (call: ShellThreadCall) => Promise<true | undefined>;
  /**
   * Offered each fresh session a person starts: an orchestrator's (with or without saving to memory
   * first, perhaps on another model), or a plain thread's or a worker's on another model. Answered
   * as `stop` is.
   */
  readonly fresh?: (call: ShellFreshSession) => Promise<true | undefined>;
  /**
   * Offered each resume of a thread whose last turn a lost machine cut off. Answered as `stop` is.
   */
  readonly resume?: (call: ShellThreadCall) => Promise<true | undefined>;
}

/** A call a person makes on a thread, as Gram offers it to the embedding app (`ShellMessages`). */
export interface ShellThreadCall {
  readonly threadId: string;
}

/** A fresh session a person starts on a thread, as Gram offers it (`ShellMessages.fresh`). */
export interface ShellFreshSession {
  readonly threadId: string;
  /**
   * An orchestrator's: `true` saves to memory first, `false` is a hard cut. Absent for a plain
   * thread or a worker, which starts fresh only on another model.
   */
  readonly checkpoint?: boolean;
  /**
   * What the fresh session opens on, where the person picked it: the agent and model, and the
   * gateway profile, reasoning variant and speed they chose with it. An app that can't open on one
   * of those refuses the call rather than open on another.
   */
  readonly model?: {
    readonly agent: string;
    readonly model: string;
    readonly profileId?: string;
    readonly variant?: string;
    readonly speed?: string;
  };
}

/** What the embedding app adds to Gram's shell. Everything is optional. */
/**
 * A row the embedding app adds to the palette (⌘K): one of its pages to go to, or a command. It
 * goes to `to`, a path under the app, or calls `run`.
 */
export type ShellPaletteEntry = ShellPaletteEntryBase &
  (
    | { readonly to: string; readonly run?: undefined }
    | { readonly to?: undefined; readonly run: () => void }
  );

export interface ShellPaletteEntryBase {
  /** Stable among the app's entries. */
  readonly id: string;
  readonly label: string;
  /** Said after the label, quieter: what it is or where ("Agent", "Settings"). */
  readonly hint?: string;
  /** Other words that find it, not shown: "theme" for a page called Appearance. */
  readonly keywords?: readonly string[];
}

/**
 * What the embedding app adds to the palette beyond its navigation groups' rows, which the
 * palette already lists under Go to.
 */
export interface ShellPalette {
  /**
   * Pages to find by name, too many for Go to: each of the app's own records, a settings row. Once
   * something is typed, those that match are listed under `placesLabel`, after Go to and before
   * the threads, four and a Show more. With nothing typed they are not listed.
   */
  readonly places?: readonly ShellPaletteEntry[];
  /** The heading of `places`. "Pages" when left out. */
  readonly placesLabel?: string;
  /**
   * Commands, listed with Gram's own under Commands: behind `>` and the Actions filter, first.
   * The app's own words ("New dashboard", "Run Release notes").
   */
  readonly actions?: readonly ShellPaletteEntry[];
}

export interface ShellContributions {
  /**
   * Hears which thread the window is on, by its id: once as the app starts, then each time that
   * changes, `undefined` on any page that is not a thread's. Heard in every layout, with the sidebar
   * hidden, on a phone and in a pane. A thread shown inside a page of yours (`ShellThread`) is not
   * told. Read once, when the app mounts.
   */
  readonly onThread?: (threadId: string | undefined) => void;
  /** Pages beside Gram's own. Read once, when the app mounts. */
  readonly routes?: readonly ShellRoute[];
  /**
   * The page at `/`, in place of Gram's home: what Gram shows with nothing open, and its first-run
   * welcome ("Open a repository"), which is then never shown. Read once, when the app mounts.
   */
  readonly home?: ShellHome;
  /** Forms for starting work, in place of Gram's own. Read once, when the app mounts. */
  readonly newForms?: ShellNewForms;
  /** Groups of destinations. Replaceable later through `GramHandle.update`. */
  readonly navigation?: readonly ShellNavigationGroup[];
  /** Pages and commands the palette lists beside Gram's own. Replaceable through `GramHandle.update`. */
  readonly palette?: ShellPalette;
  /**
   * A switcher of the embedding app's own (organisations, workspaces on other servers), drawn at
   * the head of the sidebar and, while that is hidden, at the start of the title bar. Replaceable
   * later through `GramHandle.update`.
   */
  readonly workspaceSwitcher?: ComponentType<ShellSlotProps>;
  /**
   * Whether the sidebar lists Gram's workspaces and threads (the open sidebar's and the drawer's
   * lists, the compact sidebar's tiles). `hidden` leaves the sidebar to Needs you, search and the
   * navigation groups; a thread still opens from those, from the palette and from its address.
   * Defaults to `shown`. Replaceable later through `GramHandle.update`.
   */
  readonly threads?: "shown" | "hidden";
  /** Where the right panel is offered. Defaults to `shown`. Replaceable through `GramHandle.update`. */
  readonly panel?: ShellPanel;
  /** What needs someone, counted by the embedding app. Replaceable through `GramHandle.update`. */
  readonly attention?: ShellAttention;
  /** How the page of every thread is worded. Replaceable through `GramHandle.update`. */
  readonly threadsPage?: ShellThreadsPage;
  /** What New starts, in place of Gram's menu. Replaceable through `GramHandle.update`. */
  readonly newEntry?: ShellNewEntry;
  /**
   * Who is signed in, by the id your proxy signs them as (`X-Gram-Actor`'s subject). What only one
   * person may answer, as what their own computer asks, is then shown to anyone else as theirs, with
   * nothing to press. It is a word on the page alone: the server checks each answer. Read once, when
   * the app mounts.
   */
  readonly signedInAs?: string;
  /** How machines started on demand are worded. Read once, when the app mounts. */
  readonly machines?: ShellMachines;
  /** The prompt box's model list, narrowed. Replaceable through `GramHandle.update`. */
  readonly models?: ShellModels;
  /**
   * The embedding app draws the navigation itself, around Gram: `navigation`, `workspaceSwitcher` and
   * `newEntry` then show only in the palette. Replaceable through `GramHandle.update`.
   */
  readonly frame?: ShellFrame;
  /** The open sidebar's look, its head and its account. Replaceable through `GramHandle.update`. */
  readonly sidebar?: ShellSidebar;
  /** Cards of the embedding app's under its own tools' calls. Read once, when the app mounts. */
  readonly toolCards?: readonly ShellToolCard[];
  /** The browser tab's title. Replaceable through `GramHandle.update`. */
  readonly document?: ShellDocument;
  /** The repositories "Add repository" offers. Read once, when the app mounts. */
  readonly repositories?: ShellRepositories;
  /** The environments a workspace's machine may start in. Read once, when the app mounts. */
  readonly environments?: ShellEnvironments;
  /**
   * A control of the embedding app's for one workspace, among the title bar's icons on its
   * orchestrator's thread, its workers' and its Memory, and beside the "…" on a phone. Where it
   * shows, those threads have no "waiting on you" strip: the control is to list what waits. Read
   * once, when the app mounts.
   */
  readonly workspaceAction?: ComponentType<ShellWorkspaceActionProps>;
  /** Which of Gram's Settings pages stay, and the app's own. Read once, when the app mounts. */
  readonly settings?: ShellSettings;
  /** Dictation in the app's own words. Read once, when the app mounts. */
  readonly voice?: ShellVoice;
  /** The app's own words and keys for a permission ask. Read once, when the app mounts. */
  readonly approvals?: ShellApprovals;
  /**
   * Messages, and the stops, fresh sessions and resumes, the app carries to threads itself. Read
   * once, when the app mounts.
   */
  readonly messages?: ShellMessages;
  /**
   * @deprecated Grok Build and Antigravity are now offered with pushes and merges set to Allow by default.
   * The server still checks the host decision hook. This option has no effect.
   */
  readonly roleAgents?: readonly ShellAgent[];
  /**
   * Companion avatars beside Gram's own, each a `gram.companion-skin/2` document (the JSON of a
   * `.gramskin`, its SVG files inline under `assets`). Each passes the same checks as one a
   * person imports (the schema, the SVG sanitiser, the size caps and 3:1 contrast against the
   * glass), and one that fails is left out with a console warning. Rive skins are taken only by a
   * build with Rive skins on. None by default. Read once, when the app mounts.
   */
  readonly companionSkins?: readonly CompanionSkinDocument[];
}

/** A `gram.companion-skin/2` document as JSON; Gram checks it before drawing it. */
export type CompanionSkinDocument = { readonly schema: string } & Readonly<Record<string, unknown>>;

/** The server one mount talks to. */
export interface GramServer {
  /**
   * Where the server answers, as a URL or a path on the page's origin, ending in `/`:
   * `/cells/acme/` puts the socket at `/cells/acme/ws` and every HTTP call beside it. Defaults to
   * `/`, the page's own origin, as the app has it on its own.
   */
  readonly base?: string;
  /**
   * Sign-in owned by the app in front. On a reconnect probe's 401, renew its cookie and return
   * true to retry; return false only for an ended session, or throw for a temporary outage.
   * `expired` takes over the page with the app's own sign-in. No credentials enter Gram.
   */
  readonly session?: {
    readonly refresh: () => Promise<boolean>;
    readonly expired: () => void;
  };
}

/**
 * A thread the in-memory server starts with, beside its own: a conversation of the embedding
 * app's, for previews and tests of the pages around the app, at an id the app chooses.
 */
/** A finished tool call in a mock thread's message: its name as the agent called it, and its answer. */
export interface MockToolCall {
  readonly name: string;
  readonly input?: unknown;
  readonly output: unknown;
}

export interface MockThread {
  readonly id: string;
  readonly title: string;
  /**
   * Its conversation so far, oldest first. An assistant message's `tools` are calls it made before
   * its text, each with its answer, drawn as any call is (and by `shell.toolCards` where one
   * matches its name), so a fixture shows what a tool card looks like in its thread.
   */
  readonly messages?: readonly {
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly tools?: readonly MockToolCall[];
  }[];
  /** It is mid-turn: working on its last message, as a thread whose agent hasn't answered yet. */
  readonly working?: boolean;
  /**
   * Makes it a worker of the named workspace's orchestrator, started with `brief` for `feature`,
   * when the mock has that workspace. `askedBy` is the id of another of these threads whose message
   * the orchestrator was answering, which the worker and its row then name.
   */
  readonly worker?: {
    readonly workspace: string;
    readonly feature: string;
    readonly brief: string;
    readonly askedBy?: string;
  };
  /**
   * Makes it a thread started before its machine, which still waits for one: on no machine, with
   * its `user` messages waiting in its queue in place of a conversation. With `failed`, no machine
   * came, and that is the sentence it says. Ignored with `worker`.
   */
  readonly awaitingMachine?: { readonly failed?: string };
}

/** A palette's ten seed colours, as Gram's own palettes define them (hex). */
export interface ThemeSeeds {
  readonly bg: string;
  readonly surface: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly accent2: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly cyan: string;
}

/** The app's look, given to `mountGram` by the page that mounts it (`MountOptions.theme`). */
export interface HostTheme {
  /** The name the palette goes by in Settings, in place of "Neutral". */
  readonly name?: string;
  /** Seeds for each mode. Either may be left out; with both, they pair. */
  readonly palettes?: {
    readonly dark?: ThemeSeeds;
    readonly light?: ThemeSeeds;
  };
  /**
   * Colours set over what the seeds derive, per mode, by the theme's names without `--`
   * (`accent`, `on-accent`, `accent-text`, `status-needs`, …): an accent apart from the links, say.
   */
  readonly colors?: {
    readonly dark?: Readonly<Record<string, string>>;
    readonly light?: Readonly<Record<string, string>>;
  };
  /** Font stacks for text, code and display. */
  readonly fonts?: {
    readonly ui?: string;
    readonly mono?: string;
    readonly display?: string;
  };
  /** Corner radii in pixels, by the theme's step names. */
  readonly radii?: Partial<Record<"2xs" | "xs" | "sm" | "md" | "lg" | "xl", number>>;
  /** `"none"`: raised cards and menus are drawn by their edge, with no shadow. */
  readonly shadows?: "none";
  /** Colours for charts in order, per mode, as `--chart-1` onwards. */
  readonly chart?: {
    readonly dark?: readonly string[];
    readonly light?: readonly string[];
  };
  /** How the open sidebar is drawn. Left out, it is Gram's own. */
  readonly sidebar?: HostSidebarTheme;
}

/**
 * The sidebar's part of a host theme. Each value left out keeps Gram's own: flush to the window's
 * edge, square, its places' glyphs in their row's colour on the chrome surface.
 */
export interface HostSidebarTheme {
  /**
   * `flush` (the default) runs the open sidebar to the window's edges with a divider on its right.
   * `inset` draws it as a panel apart from them: a margin round it, its corners rounded and an
   * outline all round. The compact strip, the sidebar shown over the page from it and a phone's
   * drawer stay flush.
   */
  readonly mode?: "flush" | "inset";
  /** The `inset` sidebar's margin from the window's edges, in pixels. Defaults to 8. */
  readonly margin?: number;
  /**
   * The open sidebar's corner radius in pixels. Defaults to 0 when `flush` and to the theme's `lg`
   * radius when `inset`.
   */
  readonly radius?: number;
  /**
   * The glyphs of the sidebar's places and controls, per mode. The current place's glyph keeps the
   * accent, and status marks keep their tones.
   */
  readonly icon?: {
    readonly dark?: string;
    readonly light?: string;
  };
  /** The sidebar's surface, per mode, the compact strip's too. */
  readonly background?: {
    readonly dark?: string;
    readonly light?: string;
  };
}

/**
 * The look a person sees until they choose their own in Settings, by name only: no colour values.
 * Each part applies only while the person hasn't picked it; their own choice always wins.
 */
export interface LookDefaults {
  /**
   * A built-in palette, by its id (`"petrol-dark"`): it takes the place of Gram's default pair,
   * and follows Mode through its pair. Settings offers it first in that pair's place, so every
   * palette card renders the palette it shows. An id that isn't built in is ignored.
   */
  readonly palette?: string;
  /** An accent laid over the palette (`ACCENTS` in `@gram/themes`). */
  readonly accent?:
    | "ink"
    | "indigo"
    | "plum"
    | "forest"
    | "sage"
    | "clay"
    | "ochre"
    | "petrol"
    | "graphite"
    | "navy";
  /** A background picture or gradient, or `"off"`. */
  readonly backdrop?:
    | "off"
    | "fjord"
    | "dunes"
    | "pines"
    | "coast"
    | "peaks"
    | "waves"
    | "snow-country"
    | "lantern-dusk"
    | "harbor-dawn"
    | "tottori"
    | "deep-blue"
    | "ink-blue"
    | "midnight-harbor"
    | "linen"
    | "sandstone"
    | "cream-gold"
    | "steel-night"
    | "indigo-dusk"
    | "fuji-morning"
    | "persimmon-haze"
    | "kyoto-dusk"
    | "ember-arc";
  /** How opaque cards, the sidebar and the title bar are over a picture. */
  readonly surfaces?: "solid" | "frosted" | "clear";
  /** The open sidebar flush with the window, or inset as a rounded panel apart from its edges. */
  readonly sidebar?: "flush" | "inset";
  /** The sidebar's icons in their row's colour, or in the accent. */
  readonly sidebarIcons?: "plain" | "accent";
  /**
   * Where the main navigation sits and whether it hides when not in use. Left out, it is the
   * sidebar at the window's left, always shown. Settings → Appearance → Navigation wins over it.
   */
  readonly navigation?: NavigationDefaults;
  /**
   * The companion avatar, by its skin id: a built-in (`mote`, `pebble`, `gram`, `sprout`,
   * `beacon`, `pip`, `prism`, `spark`, `mochi`) or one of `shell.companionSkins`. Left out, or an
   * id no skin has, it is Mote. Settings → Appearance → Companion wins over it.
   */
  readonly companion?: string;
}

/** Where the main navigation sits and how it shows. Each value left out keeps Gram's own. */
export interface NavigationDefaults {
  /**
   * `side` (the default) is the sidebar at the window's left. `dock` draws the navigation as a
   * rounded bar of icons with short labels at the window's top or bottom edge (`edge`); its
   * Overview item opens the sidebar over the page. A phone keeps its drawer either way.
   */
  readonly position?: "side" | "dock";
  /** The dock's edge of the window. Defaults to `bottom`. Ignored with `position: "side"`. */
  readonly edge?: "top" | "bottom";
  /**
   * Slides the navigation out of view while it is not in use, giving its room to the page. It
   * comes back while the pointer rests at its edge of the window, while the keyboard's focus is in
   * it (Tab reaches it, and Focus sidebar, ⌘⌥S, moves there), and with ⌘B, which shows and hides
   * it. Escape hides it again. Defaults to false.
   */
  readonly autoHide?: boolean;
}

export interface MountOptions {
  /** The element the app fills. It takes the whole window: one mount to a page. */
  readonly element: HTMLElement;
  /**
   * The server to talk to, or `"mock"` for the in-memory one the app's own development uses, with
   * no server at all: for building and testing the pages around it.
   */
  readonly server?: GramServer | "mock";
  /** With `server: "mock"`: threads it starts with, beside its own. Ignored with a real server. */
  readonly mockThreads?: readonly MockThread[];
  /**
   * The path the app's own routes sit under, when the page isn't served from the origin's root:
   * `/w/acme` puts a thread at `/w/acme/t/<id>`.
   */
  readonly basePath?: string;
  /**
   * Who is signed in, by any id of theirs that stays the same: what they write and haven't sent is
   * kept over a reload of the tab for them alone. Left out, whoever opens the tab next finds it.
   */
  readonly person?: string;
  readonly shell?: ShellContributions;
  /**
   * The app's look in this page: a palette for each mode that takes the place of Gram's default
   * one, colours set over it, fonts, radii, shadows, chart colours (`--chart-1` onwards) and the
   * sidebar's shape, glyph colour and surface. A
   * person's own palette and fonts, picked in Settings, still win. Left out, the look is Gram's.
   */
  readonly theme?: HostTheme;
  /**
   * The look a person sees until they choose their own, by name: a built-in palette, an accent, a
   * background picture, the surfaces and the sidebar's shape and icons. Unlike `theme` it carries
   * no colours, so an app can follow Gram's own palettes and still pick its default look.
   */
  readonly defaults?: LookDefaults;
  /**
   * Where a person's look (Settings → Appearance and their own palettes) is kept. `server`, the
   * default, saves it with the server's settings, which win when the app starts and whenever its
   * event stream reconnects. `device` keeps it in this browser alone, the same against every server
   * the page mounts: for an app that mounts many servers from one origin, or a server several
   * people share. The server's saved look is then neither read nor changed.
   */
  readonly appearance?: "server" | "device";
  /**
   * Where a person's voice settings and their own words for dictation (Settings → Voice) are kept.
   * `server`, the default, saves them with the server's settings. `device` keeps them in this
   * browser alone and never reads or changes the server's: for a server several people share.
   */
  readonly voice?: "server" | "device";
  /**
   * How much of the app's own frame it draws. `window`, the default, is the whole app: its
   * navigation (the sidebar, the compact strip, a dock or a phone's drawer) and the title bar over
   * the page. `pane` draws neither, only the page and the right panel, for a page shown inside
   * another app's window, whose own sidebar and title bar sit around it. The keys still work: ⌘K
   * opens the palette, ⌘⌥B shows and hides the right panel.
   */
  readonly chrome?: "window" | "pane";
  /**
   * The address on this origin of the document an HTML file of a thread's is shown in, in the Preview
   * tab: `/page-frame.html`. An agent wrote the file, so it needs an address of its own, whose
   * `Content-Security-Policy` has `sandbox allow-scripts allow-forms`, lets inline and `data:` scripts
   * and styles run, and lets nothing load or connect. The document posts `{ type: "gram-page-ready" }`
   * to its parent, and puts the `html` of the `{ type: "gram-page", html }` it is answered with in its
   * own place (`document.open`, `write`, `close`), once and from its parent only. Left out, HTML files
   * are shown as their source.
   */
  readonly pageFrame?: string;
}

/**
 * How a thread's notice is drawn: `info` with a quiet glyph, `needs-attention` with a warning glyph
 * and edge, for something the person should act on.
 */
export type ShellThreadNoticeTone = "info" | "needs-attention";

/** The one button a thread's notice may have. */
export interface ShellThreadNoticeAction {
  /** The button's words, cut to 40 characters. */
  readonly label: string;
  /** Called on a click or Enter. The notice stays until you clear it. */
  readonly run: () => void;
}

/**
 * What the embedding app tells a person about one thread that Gram doesn't know, such as that it
 * runs on a fallback credential and how to fix it. Drawn as a bar across the top of the thread's
 * conversation, above its title bar. Every string is shown as plain text: markup and links are not,
 * so a link is the `action`.
 */
export interface ShellThreadNotice {
  /** The notice, one sentence or two, cut to 200 characters. */
  readonly text: string;
  /** A quieter second line, cut to 300 characters. */
  readonly detail?: string;
  /** `info` when left out. */
  readonly tone?: ShellThreadNoticeTone;
  readonly action?: ShellThreadNoticeAction;
  /** Whether the person can dismiss it: a Dismiss button, which takes it away. */
  readonly dismissible?: boolean;
  /** Called once the person dismisses it, not when you clear it. */
  readonly onDismiss?: () => void;
}

/** The part of a person's look an embedding app may keep for them, to show it on every device. */
export interface PersonLook {
  readonly mode: "system" | "light" | "dark";
  /** A built-in palette's id. Left out while the person uses a palette they made themselves. */
  readonly palette?: string;
}

/** Reads, applies and follows the person's look in this page. */
export interface PersonLookHandle {
  get(): PersonLook;
  /**
   * Applies `look` as if the person had picked it. Without a palette, or with one this version
   * does not have, theirs stays. The rest of Settings → Appearance is untouched.
   */
  set(look: PersonLook): void;
  /** Told of each look the person picks, never of one `set` applied. Answers what ends it. */
  onChange(listener: (look: PersonLook) => void): () => void;
}

/** The person's whole look on a page Gram's app isn't mounted on, while `LookSettings` changes it. */
export interface LookHandle extends PersonLookHandle {
  /**
   * Takes over the page's look from what this browser keeps, and draws it again on every change
   * until the answer is called. `shown` runs after each drawing. `defaults` are the ones the app
   * mounts Gram with.
   */
  show(defaults?: LookDefaults, shown?: () => void): () => void;
}

export interface GramHandle {
  /**
   * Whether the server has its hosted features on. While it is off the app mounts as it is on its
   * own and `shell` is left out whole: no page, group or switcher is added.
   */
  readonly shell: "on" | "off";
  /**
   * Replaces what `next` names of the navigation groups, the switcher, the thread list, the
   * right panel's pages, the attention count, the sidebar's look, the tab's title, the model list and
   * the palette's pages and commands, and leaves
   * what it doesn't name as it is: `update({ navigation })` changes counts and keeps the
   * switcher. A key given as `undefined` takes that part away. Routes stay as mounted.
   */
  update(
    next: Pick<
      ShellContributions,
      | "navigation"
      | "workspaceSwitcher"
      | "threads"
      | "panel"
      | "attention"
      | "threadsPage"
      | "newEntry"
      | "sidebar"
      | "frame"
      | "document"
      | "models"
      | "palette"
    >,
  ): void;
  /**
   * Shows `notice` on the thread `threadId` wherever it is open, in place of the one it had. It
   * stays until you clear it or the person dismisses it. Ignored while `shell` is `off`.
   */
  setThreadNotice(threadId: string, notice: ShellThreadNotice): void;
  /** Takes the thread's notice away, if it has one. */
  clearThreadNotice(threadId: string): void;
  /**
   * Forgets what the person wrote and hasn't sent, in the page and in the tab, for when they sign
   * out. The page keeps nothing over a reload after it.
   */
  forgetUnsent(): void;
  /**
   * The person's mode and palette, for an app that keeps them with its own account. Use it with
   * `appearance: "device"`, so Gram's server does not keep them as well.
   */
  readonly look: PersonLookHandle;
  /** Moves the window to a path under the app. */
  navigate(to: string): Promise<void>;
  /**
   * Takes the app off the page and closes its connection. The same page can mount it again, against
   * the same server, without loading: what it knew of the threads is there at once.
   */
  unmount(): void;
}

/** Mounts Gram's web app, whole, in `options.element`. */
export type MountGram = (options: MountOptions) => Promise<GramHandle>;

/** A link to a path under the app that moves the window without loading the page again. */
export type ShellLinkComponent = ComponentType<{
  to: string;
  className?: string;
  children?: ReactNode;
}>;

/**
 * One thread inside a page of the embedding app's: its transcript, cards and composer, without
 * the thread's own header, filling the element it is put in. The same thread as on its own page
 * (`/t/<id>`), so what is sent here is sent there.
 */
export type ShellThreadComponent = ComponentType<{
  threadId: string;
  /**
   * The words in its empty prompt box, for a page that shows more than one thread and has to say
   * which one a message goes to: "Message the release agent…". "Steer this thread…" when left out.
   */
  placeholder?: string;
  /**
   * How much of the thread it draws. `simple` is a plain chat: what the person wrote, what the agent
   * sent them with `message_user` (or its closing words, for a turn that sent nothing), what it asks
   * or leaves them, your own tool cards, and one line for a turn that is working, stopped, failed or
   * ended without an answer. `detailed` is everything the agent did. It changes the view alone, so
   * it can be switched at any time on any thread. The reader's own "Show activity" when left
   * out.
   */
  view?: "simple" | "detailed";
  /**
   * Shows the thread in detail, for your own switch: a simple view offers it under a turn that ended
   * without an answer. No such button when left out.
   */
  onShowDetails?: () => void;
}>;

/** The working panels of a thread that `ShellThreadPanel` shows. */
export type ShellThreadPanelTab = "diff" | "pr" | "files" | "terminal";

/**
 * One thread's working panels inside a page of the embedding app's: its diff, its pull request,
 * its files and its terminal, under a row of tabs, filling the element it is put in. They are the
 * right panel's own, for the same thread as on its own page (`/t/<id>`), without the panel's other
 * tabs. `tab` picks the one shown and `onTabChange` hears a change; without `tab` it keeps its own,
 * starting on the diff. For a sheet or a pane of yours that shows what a thread changed.
 */
export type ShellThreadPanelComponent = ComponentType<{
  threadId: string;
  tab?: ShellThreadPanelTab;
  onTabChange?: (tab: ShellThreadPanelTab) => void;
}>;

/**
 * One message as `useShellReply` reads it. Its parts so far are as Gram stores a message's:
 * `{ type: "text", text }` for its words, and `{ type: "dynamic-tool", toolName, input, state }` for
 * a tool call. Kinds are added over time, so skip the ones you don't know.
 */
export type ShellReplyMessage = Readonly<{
  id: string;
  parts: ReadonlyArray<Readonly<{ type: string }>>;
}>;

/** What answered a thread's last prompt so far, as `useShellReply` reads it. */
export type ShellReply = Readonly<{
  /** The message it answers; none while the thread isn't read or has no prompt yet. */
  prompt?: ShellReplyMessage;
  /** The messages of the answer, oldest first. */
  messages: ReadonlyArray<ShellReplyMessage>;
}>;

/**
 * For a page of the embedding app's that draws a conversation itself: what a thread answered its
 * last prompt with, growing as the agent writes it. A subagent's messages are left out. Empty until
 * the thread's feed is read, where the reader may not open the thread, and without a thread, which
 * subscribes to nothing: pass one only while a reply is due. The feed is the thread view's own, so
 * a page that shows both asks for it once.
 */
export type UseShellReply = (threadId: string | undefined) => ShellReply;

/** A message of the turn a thread is on. */
export type FollowedMessage = Readonly<{
  id: string;
  role: string;
  parts: ReadonlyArray<Readonly<{ type: string }>>;
  metadata?: unknown;
}>;

/** What a shell command does, told from the command itself and never from what the agent says of it. */
export interface CommandWords {
  /** One sentence. */
  readonly says: string;
  /** What to know before saying yes, a few words each, the most serious first. */
  readonly marks: readonly string[];
  /** What the sentence can't promise, or what is delicate about it. */
  readonly caution?: string;
}

/** Says in one sentence what a shell command does. What it can't read for certain, it says so. */
export type DescribeCommand = (command: string) => CommandWords;

/** The agent's own words for a command, unless they only repeat the command. */
export type OwnWords = (agentSays: string | undefined, command: string) => string | undefined;

/** Whether a command came cut, so no page can show all of it. */
export type CommandIsCut = (command: string) => boolean;

/** Whether some of a command could not be read for certain. */
export type NotAllRead = (words: CommandWords) => boolean;

/** For a page or a switcher of the embedding app's: where the window is, and a way to move it. */
export type UseShellLocation = () => {
  /** The path under the app, without `basePath`. */
  readonly pathname: string;
  /** The query string with its leading question mark, or an empty string. */
  readonly search: string;
  /**
   * Moves the window to `to`, a path under the app. `replace` takes the place of the current entry
   * in the history instead of adding one: for a page that sends the window on (a redirect), so
   * the browser's Back does not land on it and be sent on again.
   */
  navigate(to: string, options?: { readonly replace?: boolean }): Promise<void>;
};

/** A drawing an agent made with `show_widget`, for `ThreadDrawing`: a message's `data-widget` part. */
export interface ThreadDrawingProps {
  readonly widget: { readonly id: string; readonly title: string; readonly svg: string };
}
