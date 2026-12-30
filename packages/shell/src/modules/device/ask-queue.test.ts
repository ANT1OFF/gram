import { displayCommand } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { ASK_ARM_MS } from "./ask-page.ts";
import { type AskSurface, makeAskQueue } from "./ask-queue.ts";
import { ANOTHER_PERSON, WRITER_UNKNOWN, askView, looksAlike, offerView } from "./ask-view.ts";
import type { AskRequest } from "./gate.ts";

const request = (requestId: string, command = "npm test"): AskRequest => ({
  approval: {
    origin: "https://gram.example.com",
    workspace: "w1",
    requestId,
    kind: "exec",
    folder: "/home/ada/code/app",
    target: "/home/ada/code/app",
    command,
    timeoutMs: 120_000,
  },
  hash: `hash-${requestId}`,
  folderLabel: "app",
  display: displayCommand(command),
  thread: { id: "t1", title: "Fix the build" },
  actorName: "Ada",
  othersWrote: false,
  grantIssuedAt: new Date(2026, 10, 11, 14, 2).getTime(),
});

/** A window that records what it was told. */
const fakeSurface = () => {
  const shown: Array<{ show: string; command: string }> = [];
  const withdrawn: Array<string> = [];
  const again: Array<string> = [];
  const choices: Array<ReadonlyArray<string> | undefined> = [];
  let hidden = 0;
  const surface: AskSurface = {
    show: async (show, view) => {
      choices.push(view.choices);
      shown.push({
        show,
        command: view.target.pieces.map((piece) => ("text" in piece ? piece.text : "")).join(""),
      });
    },
    withdraw: (show) => withdrawn.push(show),
    again: (show) => again.push(show),
    hide: () => {
      hidden += 1;
    },
  };
  return { surface, shown, withdrawn, again, choices, hidden: () => hidden };
};

const setUp = () => {
  const clock = { at: 0 };
  const fake = fakeSurface();
  const notified: Array<string> = [];
  const queue = makeAskQueue({
    surface: fake.surface,
    view: (asked) => askView({ request: asked, machine: "this computer" }),
    notify: (view) => notified.push(view.heading),
    elapsed: () => clock.at,
  });
  return { queue, fake, clock, notified };
};

const tick = () => new Promise((later) => setTimeout(later, 0));

describe("the asks, one at a time", () => {
  it("shows one ask, allows it only after a full second, and then shows the next", async () => {
    const { queue, fake, clock, notified } = setUp();
    const first = queue.ask(request("r1"), new AbortController().signal);
    const second = queue.ask(request("r2", "make"), new AbortController().signal);
    await tick();
    expect(fake.shown.map((item) => item.command)).toEqual(["npm test"]);
    expect(notified).toEqual(["Run a command"]);
    const show = fake.shown[0]?.show ?? "";
    clock.at += ASK_ARM_MS - 1;
    queue.answered(show, "allow");
    await tick();
    expect(queue.waiting()).toBe(2);
    clock.at += 1;
    queue.answered(show, "allow");
    expect(await first).toEqual({ allowed: true, hash: "hash-r1" });
    await tick();
    expect(fake.shown.map((item) => item.command)).toEqual(["npm test", "make"]);
    // An answer for an ask no longer on screen counts for nothing.
    clock.at += ASK_ARM_MS;
    queue.answered(show, "allow");
    queue.answered(fake.shown[1]?.show ?? "", "refuse");
    expect(await second).toEqual({ allowed: false });
    await tick();
    expect(fake.hidden()).toBe(1);
  });

  it("keeps an ask taken back on screen as withdrawn until the person dismisses it", async () => {
    const { queue, fake, clock } = setUp();
    const takeBack = new AbortController();
    const first = queue.ask(request("r1"), takeBack.signal);
    const second = queue.ask(request("r2", "make"), new AbortController().signal);
    await tick();
    const show = fake.shown[0]?.show ?? "";
    takeBack.abort();
    expect(await first).toEqual({ allowed: false });
    expect(fake.withdrawn).toEqual([show]);
    // Nothing slides into its place: an allow there does nothing, and the next waits.
    clock.at += ASK_ARM_MS * 2;
    queue.answered(show, "allow");
    await tick();
    expect(fake.shown).toHaveLength(1);
    queue.answered(show, "dismiss");
    await tick();
    expect(fake.shown.map((item) => item.command)).toEqual(["npm test", "make"]);
    queue.close();
    expect(await second).toEqual({ allowed: false });
  });

  it("drops an ask taken back while it waited, and refuses everything when closed", async () => {
    const { queue, fake } = setUp();
    const waitingBack = new AbortController();
    void queue.ask(request("r1"), new AbortController().signal);
    const second = queue.ask(request("r2"), waitingBack.signal);
    await tick();
    waitingBack.abort();
    expect(await second).toEqual({ allowed: false });
    expect(queue.waiting()).toBe(1);
    queue.close();
    expect(queue.waiting()).toBe(0);
    expect(await queue.ask(request("r3"), new AbortController().signal)).toEqual({
      allowed: false,
    });
    expect(fake.shown).toHaveLength(1);
  });

  it("never sticks: a withdrawal while drawing, a failed draw, a window gone, a view that throws", async () => {
    // Withdrawn while the window was still drawing it: marked again once drawn, and a refusal
    // lets it go.
    let draw: (() => void) | undefined;
    let fail: (() => void) | undefined;
    const withdrawn: Array<string> = [];
    const shown: Array<string> = [];
    const clock = { at: 0 };
    let views = 0;
    const queue = makeAskQueue({
      surface: {
        show: (show) =>
          new Promise<void>((done, failed) => {
            shown.push(show);
            draw = done;
            fail = () => failed(new Error("gone"));
          }),
        withdraw: (show) => withdrawn.push(show),
        again: () => undefined,
        hide: () => undefined,
      },
      view: (asked) => {
        views += 1;
        if (asked.approval.requestId === "broken") throw new Error("no view");
        return askView({ request: asked, machine: "this computer" });
      },
      notify: () => {
        throw new Error("no notifications");
      },
      elapsed: () => clock.at,
    });
    const takeBack = new AbortController();
    const first = queue.ask(request("r1"), takeBack.signal);
    const second = queue.ask(request("r2"), new AbortController().signal);
    const third = queue.ask(request("r3"), new AbortController().signal);
    const broken = queue.ask(request("broken"), new AbortController().signal);
    const fourth = queue.ask(request("r4"), new AbortController().signal);
    await tick();
    takeBack.abort();
    expect(await first).toEqual({ allowed: false });
    draw?.();
    await tick();
    expect(withdrawn).toEqual([shown[0], shown[0]]);
    queue.answered(shown[0] ?? "", "refuse");
    await tick();
    expect(shown).toHaveLength(2);
    // A draw that fails after nothing answered: refused, and the next is drawn.
    fail?.();
    expect(await second).toEqual({ allowed: false });
    await tick();
    expect(shown).toHaveLength(3);
    // The window goes with the ask on it: refused, and the next is drawn.
    // A window gone late, for an ask no longer on screen, changes nothing.
    queue.gone(shown[1] ?? "");
    expect(shown).toHaveLength(3);
    queue.gone(shown[2] ?? "");
    expect(await third).toEqual({ allowed: false });
    // A view that throws is refused, and the queue moves on past it.
    expect(await broken).toEqual({ allowed: false });
    await tick();
    expect(shown).toHaveLength(4);
    expect(views).toBe(5);
    clock.at += ASK_ARM_MS;
    queue.answered(shown[3] ?? "", "allow");
    expect(await fourth).toEqual({ allowed: true, hash: "hash-r4" });
  });

  it("refuses an ask the window couldn't draw", async () => {
    const clock = { at: 0 };
    const queue = makeAskQueue({
      surface: {
        show: async () => {
          throw new Error("gone");
        },
        withdraw: () => undefined,
        again: () => undefined,
        hide: () => undefined,
      },
      view: (asked) => askView({ request: asked, machine: "this computer" }),
      notify: () => undefined,
      elapsed: () => clock.at,
    });
    expect(await queue.ask(request("r1"), new AbortController().signal)).toEqual({
      allowed: false,
    });
  });
});

describe("what the ask says", () => {
  it("keeps what the app vouches for apart from what the server says", () => {
    const view = askView({
      request: { ...request("r1", "echo a‮b && ./run.sh"), reason: "To check", othersWrote: true },
      machine: "this Mac",
      local: () => "14:02",
    });
    expect(view.server).toBe("https://gram.example.com");
    expect(view.folderPath).toBe("/home/ada/code/app");
    expect(view.grantLine).toBe("You wrote to this thread from this Mac at 14:02.");
    expect(view.says.map((item) => item.label)).toEqual(["Thread", "Workspace"]);
    expect(view.agentSays?.pieces).toEqual([{ kind: "text", text: "To check" }]);
    expect(view.says.filter((item) => item.behind).map((item) => item.label)).toEqual([
      "Workspace",
    ]);
    expect(view.notable).toEqual(["Runs code from this folder (./run.sh)"]);
    expect(view.warnings).toEqual(
      expect.arrayContaining([
        "This has characters you can't see, drawn as codes.",
        `${WRITER_UNKNOWN}. That can steer what its agent does here, for as long as your yes lasts.`,
      ]),
    );
    expect(view.facts).toEqual(
      expect.arrayContaining(["Runs echo, ./run.sh", "Runs code from this folder (./run.sh)"]),
    );
    expect(view.allowLabel).toBe("Run once");
  });

  it("says that another person was there only where that is known, and what it means", () => {
    const warned = (more: Partial<AskRequest>) =>
      askView({ request: { ...request("r1"), ...more }, machine: "this Mac" }).warnings;
    expect(warned({ othersWrote: false, anotherPerson: true })).toEqual([]);
    const lasts = "That can steer what its agent does here, for as long as your yes lasts.";
    expect(warned({ othersWrote: true })).toEqual([`${WRITER_UNKNOWN}. ${lasts}`]);
    expect(warned({ othersWrote: true, anotherPerson: true })).toEqual([
      `${ANOTHER_PERSON}. ${lasts}`,
    ]);
    const { approval } = request("r1");
    const app = { othersWrote: true, approval: { ...approval, kind: "app" } } as const;
    expect(warned(app)).toEqual([`${WRITER_UNKNOWN}. ${lasts}`]);
    expect(warned({ ...app, anotherPerson: true })).toEqual([`${ANOTHER_PERSON}. ${lasts}`]);
    expect(warned({ ...app, othersWrote: false })).toEqual([]);
    for (const said of [...warned(app), ...warned({ othersWrote: true })])
      expect(said).not.toMatch(/command|running/);
  });

  it("says when they wrote there only where this app vouches for it", () => {
    const view = askView({ request: { ...request("r1"), grantIssuedAt: 0 }, machine: "this Mac" });
    expect(view.grantLine).toBe(
      "You haven't written to this thread from here in the last few minutes.",
    );
  });

  it("shows a read's real path and size, and never a clean bill for a command", () => {
    const read = askView({
      request: {
        ...request("r1"),
        approval: {
          ...request("r1").approval,
          kind: "read",
          target: "/home/ada/code/app/a.md",
          command: "",
        },
        size: 2048,
      },
      machine: "this computer",
    });
    expect(read.target.pieces).toEqual([{ kind: "text", text: "/home/ada/code/app/a.md" }]);
    expect(read.size).toBe("2.0 KB");
    expect(read.facts).toEqual([]);
    const plain = askView({ request: request("r2", "true"), machine: "this computer" });
    expect(plain.facts).toEqual(["Runs true"]);
    const changed = askView({
      request: request("r3", "ls"),
      machine: "this computer",
      folderChanged: true,
    });
    expect(changed.facts).toContain("The folder changed since you last allowed a command here.");
  });
});

const warned = (title: string) =>
  askView({
    request: { ...request("r1", "ls"), thread: { id: "t1", title } },
    machine: "this Mac",
  }).warnings;

describe("letters that can pass for others", () => {
  it("doesn't warn of a title's dots, dashes, accents or emoji", () => {
    for (const title of ["Orchestrator · Shop", "Møller’s café – naïve…", "Ship it 🚀", "a → b"])
      expect(warned(title), title).toEqual([]);
  });

  it("warns of letters from another script, and of Latin's own odd ones", () => {
    for (const title of ["Orсhestrator", "Οrchestrator", "ｒｕｎ", "𝗋𝗎𝗇", "adm\u0131n", "ＯＫ"])
      expect(warned(title), title).toEqual([
        "What the server says has letters that can look like others.",
      ]);
    expect(looksAlike("plain")).toBe(false);
  });

  it("still warns of any such character in a command or a folder", () => {
    const command = askView({ request: request("r1", "echo ·"), machine: "this Mac" });
    expect(command.warnings).toEqual([
      "This has letters outside plain English text, which can look like others.",
    ]);
    const asked = request("r2", "ls");
    const folder = askView({
      request: { ...asked, approval: { ...asked.approval, target: "/home/ada/c·de" } },
      machine: "this Mac",
    });
    expect(folder.warnings).toEqual([
      "The folder's name has letters outside plain English, which can look like others.",
    ]);
  });

  it("names nobody by an account's id", () => {
    const view = askView({
      request: { ...request("r1"), actorName: "user_made_up" },
      machine: "this Mac",
    });
    expect(JSON.stringify(view)).not.toContain("user_made_up");
  });
});

describe("a surface taken away, as when a quit is called off", () => {
  it("refuses the ask it drew and draws the next", async () => {
    const { queue, fake } = setUp();
    const first = queue.ask(request("r1"), new AbortController().signal);
    void queue.ask(request("r2", "make"), new AbortController().signal);
    await tick();
    queue.surfaceGone();
    expect(await first).toEqual({ allowed: false });
    await tick();
    expect(fake.shown.map((item) => item.command)).toEqual(["npm test", "make"]);
  });
});

describe("an offer of the app's own", () => {
  it("waits its turn behind an ask, and takes a yes only after the full second", async () => {
    const { queue, fake, clock } = setUp();
    const first = queue.ask(request("r1"), new AbortController().signal);
    const offered = queue.offer(
      offerView({ heading: "Lend?", body: "Why", allowLabel: "Choose", refuseLabel: "Not Now" }),
      new AbortController().signal,
    );
    await tick();
    expect(fake.shown).toHaveLength(1);
    queue.answered(fake.shown[0]!.show, "refuse");
    expect(await first).toEqual({ allowed: false });
    await tick();
    queue.answered(fake.shown[1]!.show, "allow");
    expect(queue.waiting()).toBe(1);
    clock.at += ASK_ARM_MS;
    queue.answered(fake.shown[1]!.show, "allow");
    expect(await offered).toBe(true);
  });

  it("is a no when refused, taken back, or its window goes", async () => {
    const { queue, fake } = setUp();
    const view = offerView({ heading: "Lend?", body: "", allowLabel: "Yes", refuseLabel: "No" });
    const takeBack = new AbortController();
    const refused = queue.offer(view, takeBack.signal);
    await tick();
    queue.answered(fake.shown[0]!.show, "refuse");
    expect(await refused).toBe(false);
    const gone = queue.offer(view, takeBack.signal);
    await tick();
    queue.gone(fake.shown[1]!.show);
    expect(await gone).toBe(false);
    const back = queue.offer(view, takeBack.signal);
    await tick();
    takeBack.abort();
    expect(await back).toBe(false);
  });
});

const offeredChoices = async (othersWrote = false) => {
  const set = setUp();
  const confirms: Array<(held: boolean) => void> = [];
  const choice = (label: string) => ({
    label,
    take: () => new Promise<boolean>((done) => confirms.push(done)),
  });
  const takeBack = new AbortController();
  const answer = set.queue.ask({ ...request("r1"), othersWrote }, takeBack.signal, [
    choice("For an hour"),
    choice("Always"),
  ]);
  await tick();
  const show = set.fake.shown[0]!.show;
  return { ...set, confirms, answer, show, takeBack };
};

describe("a longer yes beside the plain one", () => {
  it("allows the ask only after its full second, and once the person confirmed it", async () => {
    const { queue, fake, clock, confirms, answer, show } = await offeredChoices();
    expect(fake.choices).toEqual([["For an hour", "Always"]]);
    clock.at = ASK_ARM_MS - 1;
    queue.answered(show, "choice-1");
    expect(confirms).toHaveLength(0);
    clock.at = ASK_ARM_MS;
    queue.answered(show, "choice-7");
    queue.answered(show, "choice-1");
    queue.answered(show, "choice-0");
    expect(confirms).toHaveLength(1);
    expect(queue.waiting()).toBe(1);
    confirms[0]!(true);
    expect(await answer).toEqual({ allowed: true, hash: "hash-r1" });
  });

  it("goes on asking when it wasn't confirmed, from a new second", async () => {
    const { queue, fake, clock, confirms, answer, show } = await offeredChoices();
    clock.at = ASK_ARM_MS;
    queue.answered(show, "choice-0");
    clock.at += 5_000;
    confirms[0]!(false);
    await tick();
    expect(fake.again).toEqual([show]);
    queue.answered(show, "allow");
    queue.answered(show, "choice-0");
    expect(queue.waiting()).toBe(1);
    expect(confirms).toHaveLength(1);
    clock.at += ASK_ARM_MS;
    queue.answered(show, "allow");
    expect(await answer).toEqual({ allowed: true, hash: "hash-r1" });
  });

  it("allows nothing once the ask was taken back or refused while it was confirmed", async () => {
    for (const end of ["taken back", "refused"]) {
      const { queue, clock, confirms, answer, show, takeBack } = await offeredChoices();
      clock.at = ASK_ARM_MS;
      queue.answered(show, "choice-0");
      if (end === "refused") queue.answered(show, "refuse");
      else takeBack.abort();
      confirms[0]!(true);
      expect(await answer, end).toEqual({ allowed: false });
    }
  });

  it("is offered, and taken, when someone else wrote in the thread too", async () => {
    const { queue, fake, clock, confirms, answer, show } = await offeredChoices(true);
    expect(fake.choices).toEqual([["For an hour", "Always"]]);
    clock.at = ASK_ARM_MS;
    queue.answered(show, "choice-0");
    confirms[0]!(true);
    expect(await answer).toMatchObject({ allowed: true });
  });
});
