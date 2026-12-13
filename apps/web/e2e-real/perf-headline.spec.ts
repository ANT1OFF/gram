import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { terminalText } from "../e2e/terminal";
import { threadRow } from "../e2e/thread-row";
import { startHarness, type Harness } from "./harness";
import { SLOW_3G, UNLIMITED, startSlowLink, type SlowLink } from "./slow-link";

// The headline numbers: what a person waits for on very long threads, on a phone and on a slow
// link, against the real server and the built web app. One generated database holds a 41,000-item
// thread, a 75,000-item thread and a full sidebar; an item is one part of a stored message (a
// prompt, a tool call with its output, a reply). Opt in with GRAM_PERF_HEADLINE=1. `GRAM_PERF_OUT`
// names the JSON results file, which `tools/perf/headline-chart.mjs` compares and draws.
// `GRAM_PERF_SCALE` scales the item counts (0.02 for a functional smoke run, which is not
// performance evidence) and `GRAM_PERF_REPEATS` the samples behind each median.
const PERF = process.env["GRAM_PERF_HEADLINE"] === "1";
const OUT_FILE = process.env["GRAM_PERF_OUT"] ?? join(tmpdir(), "gram-perf-headline.json");
const SCALE = Number(process.env["GRAM_PERF_SCALE"] ?? 1);
const REPEATS = Number(process.env["GRAM_PERF_REPEATS"] ?? 5);

/** Parts in one generated turn: the prompt, and a reply of a step, reasoning, tools and text. */
const TURN_ITEMS = 20;
const TOOLS_PER_TURN = TURN_ITEMS - 4;
const OPEN_ITEMS = Math.max(TURN_ITEMS * 30, Math.round(41_000 * SCALE));
const SEND_ITEMS = Math.max(TURN_ITEMS * 30, Math.round(75_000 * SCALE));
const SIDEBAR_THREADS = Math.max(4, Math.round(150 * SCALE));
/** Lines the terminal has printed before it is attached to. */
const TERMINAL_LINES = Math.max(500, Math.round(20_000 * SCALE));
/** Pages of earlier history one sample loads; each is `FEED_WINDOW_TURNS` turns. */
const EARLIER_PAGES = 10;

const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

test.skip(!PERF, "set GRAM_PERF_HEADLINE=1 to measure the headline scenarios on the real server");
test.describe.configure({ mode: "serial" });
test.setTimeout(600_000);

interface Scenario {
  readonly id: string;
  readonly label: string;
  readonly unit: "ms" | "bytes";
  /** The median of `samples`. */
  readonly value: number;
  readonly samples: readonly number[];
  /** What else was measured beside the headline value. */
  readonly detail?: Readonly<Record<string, number | string>>;
}
const scenarios: Scenario[] = [];
const median = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (n: number, digits = 1) => Number(n.toFixed(digits));
const record = (
  id: string,
  label: string,
  unit: Scenario["unit"],
  samples: readonly number[],
  detail?: Scenario["detail"],
) => {
  const value = round(median(samples));
  scenarios.push({
    id,
    label,
    unit,
    value,
    samples: samples.map((s) => round(s)),
    ...(detail ? { detail } : {}),
  });
  console.log(`${label}: ${value} ${unit}${detail ? ` ${JSON.stringify(detail)}` : ""}`);
};
const thousands = (n: number) => n.toLocaleString("en-US");

const WORDS =
  "retry clock timer flaky assertion fixture deterministic reject resolve worker queue cache index schema migration".split(
    " ",
  );
const sentence = (seed: number, words: number) =>
  Array.from({ length: words }, (_, i) => WORDS[(seed * 7 + i * 3) % WORDS.length]).join(" ");

/** The last line of turn `turn`'s reply, which a scenario waits to see painted. */
const replyOf = (turn: number) => `Seeded turn ${turn} is done.`;

/** One generated turn as its two stored messages: `TURN_ITEMS` parts between them. */
const generatedTurn = (threadId: string, turn: number) => {
  const turnId = `${threadId}-seed-turn-${turn}`;
  const createdAt = 1_700_000_000_000 + turn * 2_000;
  const user = {
    id: `${threadId}-seed-u${turn}`,
    role: "user",
    metadata: { createdAt, turnId },
    parts: [{ type: "text", text: `Seeded prompt ${turn}: ${sentence(turn, 12)}.` }],
  };
  const tools = Array.from({ length: TOOLS_PER_TURN }, (_, i) => ({
    type: "tool-Bash",
    toolCallId: `${threadId}-seed-bash-${turn}-${i}`,
    state: "output-available",
    input: { command: `pnpm vitest run ${WORDS[(turn + i) % WORDS.length]}`, description: "Test" },
    output: {
      stdout: Array.from(
        { length: 8 },
        (__, line) =>
          `  ✓ src/${WORDS[(turn + i + line) % WORDS.length]}.test.ts > ${sentence(turn + line, 6)}`,
      ).join("\n"),
      stderr: "",
      interrupted: false,
    },
  }));
  const assistant = {
    id: `${threadId}-seed-a${turn}`,
    role: "assistant",
    metadata: {
      createdAt: createdAt + 1_000,
      agent: "claude",
      model: "fake-opus",
      agentMessageIds: [`sdk-${threadId}-seed-a${turn}`],
      turnId,
    },
    parts: [
      { type: "step-start" },
      { type: "reasoning", text: sentence(turn, 40), state: "done" },
      ...tools,
      {
        type: "text",
        state: "done",
        text: [
          `${sentence(turn + 1, 30)}.`,
          "",
          `- ${sentence(turn + 2, 8)}`,
          `- ${sentence(turn + 3, 8)}`,
          "",
          replyOf(turn),
        ].join("\n"),
      },
    ],
  };
  return { turnId, createdAt, user, assistant };
};

/**
 * Appends `turns` generated turns to a thread of the stopped server's database, through the shipped
 * triggers, stamping revisions as the store does.
 */
const seedTurns = (db: DatabaseSync, threadId: string, turns: number) => {
  const insertMessage = db.prepare(
    `INSERT INTO messages (thread_id, id, seq, role, turn_id, message, rev)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertTurn = db.prepare(
    `INSERT INTO turns (id, thread_id, started_at, ended_at, reason) VALUES (?, ?, ?, ?, 'completed')`,
  );
  let seq = Number(
    (
      db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM messages WHERE thread_id = ?")
        .get(threadId) as { seq: number }
    ).seq,
  );
  let rev = Number(
    (db.prepare("SELECT rev FROM feed_revision WHERE id = 0").get() as { rev: number }).rev,
  );
  db.exec("BEGIN");
  for (let turn = 0; turn < turns; turn++) {
    const { turnId, createdAt, user, assistant } = generatedTurn(threadId, turn);
    insertTurn.run(turnId, threadId, createdAt, createdAt + 1_000);
    for (const message of [user, assistant]) {
      insertMessage.run(
        threadId,
        message.id,
        ++seq,
        message.role,
        turnId,
        JSON.stringify(message),
        ++rev,
      );
    }
  }
  db.prepare("UPDATE feed_revision SET rev = ? WHERE id = 0").run(rev);
  db.prepare("UPDATE threads SET feed_rev = ? WHERE id = ?").run(rev, threadId);
  db.exec("COMMIT");
};

/** The server's database file, wherever under the data folder this version keeps it. */
const databaseFile = (dataDir: string): string => {
  const found = (readdirSync(dataDir, { recursive: true }) as string[]).filter((name) =>
    /\.(db|sqlite)$/.test(name),
  );
  if (found.length !== 1) throw new Error(`expected one database under ${dataDir}: ${found}`);
  return join(dataDir, found[0]!);
};

/** A plain RPC client on the server's socket, outside any browser: what the server alone takes. */
interface Rpc {
  request<A = unknown>(tag: string, payload: unknown): Promise<A>;
  close(): void;
}
const openRpc = (origin: string, cookie: string, key: string) =>
  new Promise<Rpc>((resolve, reject) => {
    const url = `${origin.replace("http", "ws")}/ws`;
    const ws = new WebSocket(url, {
      headers: { cookie, "x-gram-key": key },
    } as unknown as string[]);
    const pending = new Map<
      string,
      { resolve: (v: unknown) => void; reject: (e: Error) => void }
    >();
    let nextId = 1;
    ws.addEventListener("message", (event) => {
      const data = String(event.data);
      if (!data.startsWith('{"_tag":"Exit"')) return;
      const message = JSON.parse(data) as {
        requestId: string;
        exit: { _tag: string; value?: unknown };
      };
      const waiter = pending.get(String(message.requestId));
      if (!waiter) return;
      pending.delete(String(message.requestId));
      if (message.exit._tag === "Success") waiter.resolve(message.exit.value);
      else waiter.reject(new Error(`rpc failed: ${data.slice(0, 400)}`));
    });
    ws.addEventListener("error", () => reject(new Error(`socket to ${url} failed`)));
    ws.addEventListener("open", () =>
      resolve({
        request: (tag, payload) =>
          new Promise((done, fail) => {
            const id = String(nextId++);
            pending.set(id, { resolve: done as (v: unknown) => void, reject: fail });
            ws.send(JSON.stringify({ _tag: "Request", id, tag, payload, headers: [] }));
          }),
        close: () => ws.close(),
      }),
    );
  });

/** What a page's sockets carry: the tags it asks for, when each is answered, and the bytes in. */
interface Wire {
  /** Resolves when the next request tagged `tag`, sent from now on, gets its `Exit`. */
  answered(tag: string): Promise<void>;
  /** Resolves when a feed opened from now on says `caughtUp`. */
  caughtUp(): Promise<void>;
  /** Resolves when the list of threads next arrives whole, as it does on every connection. */
  threadList(): Promise<void>;
  /** Bytes received over sockets since the last call. */
  takeBytes(): number;
  /** Since the last call: the three requests whose answers were largest, as `tag 12 KB`. */
  takeLargest(): string;
}
const watchWire = (page: Page): Wire => {
  let bytes = 0;
  const tags = new Map<string, string>();
  let byTag = new Map<string, number>();
  let sentWaiters: Array<{ tag: string; onId: (id: string) => void }> = [];
  let exitWaiters: Array<{ id: string; done: () => void }> = [];
  let caughtUpWaiters: Array<() => void> = [];
  let threadListWaiters: Array<() => void> = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      const text = typeof payload === "string" ? payload : payload.toString("utf8");
      for (const match of text.matchAll(/"_tag":"Request","id":"?(\d+)"?,"tag":"([\w.]+)"/g)) {
        const [, id, tag] = match;
        tags.set(id!, tag!);
        sentWaiters = sentWaiters.filter((waiter) => {
          if (waiter.tag !== tag) return true;
          waiter.onId(id!);
          return false;
        });
      }
    });
    socket.on("framereceived", ({ payload }) => {
      const text = typeof payload === "string" ? payload : payload.toString("utf8");
      bytes += text.length;
      const head = text.slice(0, 200);
      const tag = tags.get(/"requestId":"?(\d+)/.exec(head)?.[1] ?? "") ?? "other";
      byTag.set(tag, (byTag.get(tag) ?? 0) + text.length);
      if (head.includes('"_tag":"Exit"')) {
        const id = /"requestId":"?(\d+)/.exec(head)?.[1];
        exitWaiters = exitWaiters.filter((waiter) => {
          if (waiter.id !== id) return true;
          waiter.done();
          return false;
        });
      }
      if (text.slice(-400).includes('"type":"caughtUp"')) {
        for (const done of caughtUpWaiters.splice(0)) done();
      }
      if (text.slice(0, 400).includes('"type":"threads.snapshot"')) {
        for (const done of threadListWaiters.splice(0)) done();
      }
    });
  });
  return {
    answered: (tag) =>
      new Promise((done) => {
        sentWaiters.push({ tag, onId: (id) => exitWaiters.push({ id, done }) });
      }),
    caughtUp: () => new Promise((done) => caughtUpWaiters.push(done)),
    threadList: () => new Promise((done) => threadListWaiters.push(done)),
    takeBytes: () => {
      const out = bytes;
      bytes = 0;
      return out;
    },
    takeLargest: () => {
      const out = [...byTag]
        .toSorted((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([tag, size]) => `${tag} ${Math.round(size / 1024)} KB`)
        .join(", ");
      byTag = new Map();
      return out;
    },
  };
};

/** Two frames on: what was just rendered has been painted. */
const painted = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

const transcript = (page: Page) => page.getByTestId("transcript");

let h: Harness;
/** The way to the server that the phone and slow-link scenarios take; unlimited until set. */
let link: SlowLink;
let browser: Browser;
let page: Page;
let wire: Wire;
let rpc: Rpc;
let cookie = "";
let originKey = "";
let openThread = "";
let sendThread = "";
let smallThread = "";
let terminalThread = "";
/** Threads that stream beside the one measured, to load the server's runtime. */
let busyThreads: string[] = [];

const openTurns = OPEN_ITEMS / TURN_ITEMS;
const sendTurns = SEND_ITEMS / TURN_ITEMS;

/** Opens a page on the harness, signed in, and returns it with its socket watcher. */
const newPage = async (options: Parameters<Browser["newPage"]>[0]) => {
  const fresh = await browser.newPage(options);
  const freshWire = watchWire(fresh);
  return { page: fresh, wire: freshWire };
};

test.beforeAll(async ({ browser: given }) => {
  browser = given;
  // The git sweep would run through every measurement; the watcher still refreshes.
  h = await startHarness({ env: { GRAM_GIT_SWEEP_MS: "3600000" } });
  ({ page, wire } = await newPage({ viewport: { width: 1440, height: 900 } }));
  await h.open(page, "/");
  const cookies = await page.context().cookies(h.origin_url());
  cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  originKey = await page.evaluate(() => globalThis.localStorage.getItem("gram-origin-key") ?? "");
  rpc = await openRpc(h.origin_url(), cookie, originKey);

  // Every thread starts with one real echo turn, so the server made it as it makes any thread.
  const create = async (title: string) =>
    (
      await rpc.request<{ id: string }>("thread.create", {
        projectRoot: h.repo,
        checkout: { kind: "current" },
        title,
        input: { text: `start ${title}` },
      })
    ).id;
  // The measured threads are made last, so the sidebar lists them first, where a click reaches.
  const sidebar: string[] = [];
  for (let i = 0; i < SIDEBAR_THREADS; i++) sidebar.push(await create(`Sidebar thread ${i}`));
  busyThreads = sidebar.slice(0, BUSY_THREADS);
  openThread = await create(`Long thread, ${thousands(OPEN_ITEMS)} items`);
  sendThread = await create(`Longer thread, ${thousands(SEND_ITEMS)} items`);
  terminalThread = await create("Terminal thread");
  smallThread = await create("Short thread");
  const threads = SIDEBAR_THREADS + 4;

  const database = databaseFile(join(h.root, "data"));
  await expect
    .poll(
      () => {
        const db = new DatabaseSync(database, { readOnly: true });
        try {
          const row = db
            .prepare("SELECT COUNT(*) AS n FROM turns WHERE ended_at IS NOT NULL")
            .get() as { n: number };
          return Number(row.n);
        } finally {
          db.close();
        }
      },
      { timeout: 120_000, message: "every thread's first echo turn ends" },
    )
    .toBe(threads);

  rpc.close();
  await page.close();
  await h.restart(() => {
    const db = new DatabaseSync(database);
    seedTurns(db, openThread, openTurns);
    seedTurns(db, sendThread, sendTurns);
    for (const id of sidebar) seedTurns(db, id, 3);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
  });

  ({ page, wire } = await newPage({ viewport: { width: 1440, height: 900 } }));
  await h.open(page, "/");
  cookie = (await page.context().cookies(h.origin_url()))
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  originKey = await page.evaluate(() => globalThis.localStorage.getItem("gram-origin-key") ?? "");
  rpc = await openRpc(h.origin_url(), cookie, originKey);
  link = await startSlowLink(() => h.origin_url());
});

/** Opens `path` through the link, signed in as `h.open` signs a page in. */
const openThroughLink = async (on: Page, path: string) => {
  const [name, value] = cookie.split("; ")[0]!.split("=") as [string, string];
  await on
    .context()
    .addCookies([{ name, value, url: link.origin, httpOnly: true, sameSite: "Strict" }]);
  await on.addInitScript((key) => {
    globalThis.localStorage.setItem("gram-origin-key", key);
  }, originKey);
  await on.goto(`${link.origin}${path}`);
};

test.afterAll(async () => {
  rpc?.close();
  await link?.close();
  await page?.close();
  await h?.stop();
  if (!PERF || scenarios.length === 0) return;
  // `GRAM_PERF_LABEL` names a run that isn't this checkout's commit, such as a build of `main`.
  const commit =
    process.env["GRAM_PERF_LABEL"] ??
    execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  writeFileSync(
    OUT_FILE,
    `${JSON.stringify(
      {
        suite: "gram-perf-headline",
        commit,
        at: new Date().toISOString(),
        scale: SCALE,
        repeats: REPEATS,
        machine: `${cpus()[0]?.model ?? "unknown CPU"} ×${cpus().length}, ${process.platform}`,
        scenarios,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`results written to ${OUT_FILE}`);
});

/** Clicks `threadId` in the sidebar and returns the time until `text` of its transcript painted. */
const timeOpen = async (on: Page, threadId: string, text: string) => {
  const row = threadRow(on, threadId);
  await row.scrollIntoViewIfNeeded();
  const start = performance.now();
  await row.click();
  await expect(transcript(on).getByText(text).last()).toBeVisible({ timeout: 120_000 });
  await painted(on);
  return performance.now() - start;
};

test(`open a ${thousands(OPEN_ITEMS)}-item thread`, async () => {
  const samples: number[] = [];
  const bytes: number[] = [];
  for (let i = 0; i < REPEATS + 1; i++) {
    await timeOpen(page, smallThread, "echo: start Short thread");
    wire.takeBytes();
    const ms = await timeOpen(page, openThread, replyOf(openTurns - 1));
    // The first open also loads code and warms caches; it is reported apart.
    if (i === 0) {
      record("open-thread-cold", `Open a ${thousands(OPEN_ITEMS)}-item thread, first time`, "ms", [
        ms,
      ]);
      continue;
    }
    samples.push(ms);
    bytes.push(wire.takeBytes());
  }
  record("open-thread", `Open a ${thousands(OPEN_ITEMS)}-item thread`, "ms", samples, {
    socketKilobytes: round(median(bytes) / 1024),
  });
});

test("load earlier turns", async () => {
  await timeOpen(page, smallThread, "echo: start Short thread");
  await timeOpen(page, openThread, replyOf(openTurns - 1));
  // The row above the first message, whatever it says: asking, loading or failed.
  const earlier = page.getByRole("button", { name: /earlier messages/ });
  const pages: number[] = [];
  const bytes: number[] = [];
  const start = performance.now();
  // Registered before the page can ask: reaching the top asks by itself, the button otherwise.
  let answered = wire.answered("thread.history");
  for (let i = 0; i < EARLIER_PAGES; i++) {
    wire.takeBytes();
    const pageStart = performance.now();
    await page
      .getByRole("button", { name: "Show earlier messages" })
      .click({ timeout: 1_000 })
      .catch(() => undefined);
    await answered;
    answered = wire.answered("thread.history");
    await painted(page);
    pages.push(performance.now() - pageStart);
    bytes.push(wire.takeBytes());
    if ((await earlier.count()) === 0) break;
  }
  // The median page, not the sum: one slow page out of ten would otherwise decide the number.
  record(
    "load-earlier",
    `Load a page of earlier turns, ${thousands(20 * TURN_ITEMS)} items`,
    "ms",
    pages,
    {
      pages: pages.length,
      totalMs: round(performance.now() - start),
      slowestPageMs: round(Math.max(...pages)),
      medianPageKilobytes: round(median(bytes) / 1024),
    },
  );
});

test(`send to a ${thousands(SEND_ITEMS)}-item thread`, async () => {
  // The server's own time: the send's round trip on a bare socket, with no page in the way.
  const server: number[] = [];
  for (let i = 0; i < REPEATS; i++) {
    const start = performance.now();
    await rpc.request("thread.send", {
      threadId: sendThread,
      input: { text: `server send ${i}` },
      clientMessageId: crypto.randomUUID(),
    });
    server.push(performance.now() - start);
    await page.waitForTimeout(750);
  }
  // And what the person sees: from the keypress to the reply's first words.
  await timeOpen(page, sendThread, `echo: server send ${REPEATS - 1}`);
  const seen: number[] = [];
  const composer = page.getByRole("combobox", { name: "Message" });
  for (let i = 0; i < REPEATS; i++) {
    // The turn before has ended and the composer has let go of its text: a fill that lands while
    // either is still settling is kept as a draft and the keypress sends nothing.
    await expect(composer).toHaveText("");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await composer.fill(`page send ${i}`);
    await expect(composer).toHaveText(`page send ${i}`);
    const start = performance.now();
    await composer.press("ControlOrMeta+Enter");
    await expect(transcript(page).getByText(`echo: page send ${i}`)).toBeVisible({
      timeout: 60_000,
    });
    seen.push(performance.now() - start);
    await expect(transcript(page).locator('[data-streaming="true"]')).toHaveCount(0);
  }
  record(
    "send-server",
    `Send to a ${thousands(SEND_ITEMS)}-item thread, on the server`,
    "ms",
    server,
  );
  record(
    "send-reply",
    `Send to a ${thousands(SEND_ITEMS)}-item thread, until the reply`,
    "ms",
    seen,
  );
});

/** The value `p` in every hundred samples do not exceed. */
const percentile = (values: readonly number[], p: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
};

interface Frames {
  /** Milliseconds between one frame and the next, for every frame since `watchFrames`. */
  readonly gaps: number[];
  /** Tasks that held the main thread for over 50 ms, by how long. */
  readonly longTasks: number[];
}
/** Starts recording the page's frames and long tasks; `takeFrames` returns and clears them. */
const watchFrames = (on: Page) =>
  on.evaluate(() => {
    const w = window as unknown as { gramPerfFrames?: Frames };
    if (w.gramPerfFrames !== undefined) return;
    const frames: Frames = { gaps: [], longTasks: [] };
    w.gramPerfFrames = frames;
    let last = performance.now();
    const tick = (now: number) => {
      frames.gaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) frames.longTasks.push(entry.duration);
    }).observe({ type: "longtask" });
  });
const takeFrames = (on: Page) =>
  on.evaluate(() => {
    const frames = (window as unknown as { gramPerfFrames: Frames }).gramPerfFrames;
    return { gaps: frames.gaps.splice(0), longTasks: frames.longTasks.splice(0) };
  });
/** A frame is late when it took over two frames' time at 60 a second. */
const LATE_FRAME_MS = 34;
const mean = (values: readonly number[]) =>
  values.reduce((sum, each) => sum + each, 0) / Math.max(1, values.length);
const frameDetail = (frames: Frames) => ({
  frames: frames.gaps.length,
  p95FrameMs: round(percentile(frames.gaps, 95)),
  lateFrames: frames.gaps.filter((gap) => gap > LATE_FRAME_MS).length,
  worstFrameMs: round(Math.max(0, ...frames.gaps)),
  longTaskMs: round(frames.longTasks.reduce((sum, each) => sum + each, 0)),
});

/** The heap in use after a collection, and the DOM nodes alive. */
const memoryOf = async (on: Page) => {
  const cdp = await on.context().newCDPSession(on);
  try {
    await cdp.send("Performance.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    const heap = await cdp.send("Runtime.getHeapUsage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    return {
      heapBytes: heap.usedSize,
      nodes: metrics.find((metric) => metric.name === "Nodes")?.value ?? 0,
    };
  } finally {
    await cdp.detach();
  }
};

const STREAM_WORDS = 2_000;
test(`stream a ${thousands(STREAM_WORDS)}-word reply`, async () => {
  await timeOpen(page, smallThread, "echo: start Short thread");
  await watchFrames(page);
  const composer = page.getByRole("combobox", { name: "Message" });
  const streaming = transcript(page).locator('[data-streaming="true"]');
  const first: number[] = [];
  const average: number[] = [];
  const all: Frames = { gaps: [], longTasks: [] };
  let wallMs = 0;
  for (let i = 0; i < Math.min(REPEATS, 3); i++) {
    await expect(composer).toHaveText("");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await composer.fill(`/stream{${STREAM_WORDS}} ${i}`);
    await expect(composer).toHaveText(`/stream{${STREAM_WORDS}} ${i}`);
    const start = performance.now();
    await composer.press("ControlOrMeta+Enter");
    // The reply's first words, in the message that is still arriving.
    await expect(streaming.getByText(/thread worker review/).first()).toBeVisible({
      timeout: 60_000,
    });
    first.push(performance.now() - start);
    await takeFrames(page);
    const from = performance.now();
    await expect(transcript(page).getByText("stream done.")).toHaveCount(i + 1, {
      timeout: 120_000,
    });
    wallMs = performance.now() - from;
    const frames = await takeFrames(page);
    average.push(mean(frames.gaps));
    all.gaps.push(...frames.gaps);
    all.longTasks.push(...frames.longTasks);
    await expect(streaming).toHaveCount(0);
  }
  record("stream-first-token", "Send until the reply's first words show", "ms", first);
  // The average, since frames come in whole multiples of 16.7 ms and a percentile of them jumps
  // between two values from one run to the next. 16.7 ms is every frame on time.
  record(
    "stream-frame",
    `Average frame while a ${thousands(STREAM_WORDS)}-word reply streams`,
    "ms",
    average,
    {
      ...frameDetail(all),
      // The fake agent takes 10 s to say it: longer on screen means the page fell behind.
      streamSeconds: round(wallMs / 1000),
    },
  );
});

/** Other threads streaming at once in the busy-server scenarios. */
const BUSY_THREADS = 3;

test("stop a streaming reply", async () => {
  // Stop lands while the reply's events are queued on the thread's lock: under a first-in,
  // first-out lock it waits for what is ahead of it, so this is the lock's cost a person feels.
  await timeOpen(page, smallThread, "echo: start Short thread");
  const composer = page.getByRole("combobox", { name: "Message" });
  const streaming = transcript(page).locator('[data-streaming="true"]');
  const stopped: number[] = [];
  const server: number[] = [];
  for (let i = 0; i < Math.min(REPEATS, 3); i++) {
    for (const viaPage of [true, false]) {
      await expect(composer).toHaveText("");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
      const text = `/stream{${STREAM_WORDS}} stop ${i} ${viaPage ? "page" : "server"}`;
      await composer.fill(text);
      await expect(composer).toHaveText(text);
      await composer.press("ControlOrMeta+Enter");
      await expect(streaming.getByText(/thread worker review/).first()).toBeVisible({
        timeout: 60_000,
      });
      // A second into the reply, when the stream is in full flow.
      await page.waitForTimeout(1_000);
      const start = performance.now();
      if (viaPage) {
        await page.getByRole("button", { name: "Stop", exact: true }).click();
        await expect(streaming).toHaveCount(0, { timeout: 30_000 });
        await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({
          timeout: 30_000,
        });
        stopped.push(performance.now() - start);
      } else {
        await rpc.request("thread.interrupt", { threadId: smallThread });
        server.push(performance.now() - start);
        await expect(streaming).toHaveCount(0, { timeout: 30_000 });
      }
    }
  }
  record("stop-stream-server", "Stop a streaming reply, on the server", "ms", server);
  record("stop-stream", "Stop a streaming reply, until the composer is back", "ms", stopped);
});

test(`send while ${BUSY_THREADS} other threads stream`, async () => {
  const composer = page.getByRole("combobox", { name: "Message" });
  const sendAndWait = async (text: string) => {
    await expect(composer).toHaveText("");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await composer.fill(text);
    await expect(composer).toHaveText(text);
    const start = performance.now();
    await composer.press("ControlOrMeta+Enter");
    // The prior scenario interrupted this thread, so the server may prepend a stop note to the
    // echoed prompt; match the assistant's reply carrying `text` rather than `echo: ${text}`.
    await expect(transcript(page).getByTestId("message-assistant").getByText(text)).toBeVisible({
      timeout: 60_000,
    });
    const ms = performance.now() - start;
    await expect(transcript(page).locator('[data-streaming="true"]')).toHaveCount(0);
    return ms;
  };
  const quiet: number[] = [];
  const busy: number[] = [];
  for (let i = 0; i < REPEATS; i++) {
    // A second for the last round's stops to settle, so the quiet send is quiet.
    await page.waitForTimeout(1_000);
    quiet.push(await sendAndWait(`quiet send ${i}`));
    // Each busy thread streams a long reply; the send lands while every one of them is talking.
    await Promise.all(
      busyThreads.map((threadId) =>
        rpc.request("thread.send", {
          threadId,
          input: { text: `/stream{${STREAM_WORDS}} busy ${i}` },
          clientMessageId: crypto.randomUUID(),
        }),
      ),
    );
    await page.waitForTimeout(1_000);
    busy.push(await sendAndWait(`busy send ${i}`));
    await Promise.all(busyThreads.map((threadId) => rpc.request("thread.interrupt", { threadId })));
  }
  record(
    "send-busy",
    `Send while ${BUSY_THREADS} other threads stream, until the reply`,
    "ms",
    busy,
    { quietMs: round(median(quiet)) },
  );
});

test(`scroll a ${thousands(OPEN_ITEMS)}-item thread`, async () => {
  await timeOpen(page, smallThread, "echo: start Short thread");
  const small = await memoryOf(page);
  await timeOpen(page, openThread, replyOf(openTurns - 1));
  await watchFrames(page);
  await takeFrames(page);
  // A steady drag of the scrollbar: a third of a screen every frame, up for four seconds and back
  // down, through whatever earlier turns the thread loads on the way.
  const travelled = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="transcript"]')!;
    const target = [root, ...root.querySelectorAll("*")]
      .concat(root.parentElement === null ? [] : [root.parentElement])
      .find(
        (element) =>
          /auto|scroll/.test(getComputedStyle(element).overflowY) &&
          element.scrollHeight > element.clientHeight + 10,
      );
    if (target === undefined) throw new Error("the transcript has nothing that scrolls");
    const step = Math.round(target.clientHeight / 3);
    let moved = 0;
    for (const direction of [-1, 1]) {
      for (let i = 0; i < 240; i++) {
        const before = target.scrollTop;
        target.scrollTop = before + direction * step;
        await new Promise<void>((done) => requestAnimationFrame(() => done()));
        moved += Math.abs(target.scrollTop - before);
      }
    }
    return moved;
  });
  const frames = await takeFrames(page);
  const large = await memoryOf(page);
  record(
    "thread-scroll-frame",
    `Average frame while scrolling a ${thousands(OPEN_ITEMS)}-item thread`,
    "ms",
    [mean(frames.gaps)],
    { ...frameDetail(frames), scrolledPixels: Math.round(travelled) },
  );
  record(
    "thread-memory",
    `Memory a ${thousands(OPEN_ITEMS)}-item thread holds after scrolling it`,
    "bytes",
    [large.heapBytes],
    {
      domNodes: large.nodes,
      shortThreadMegabytes: round(small.heapBytes / 1024 / 1024),
      shortThreadDomNodes: small.nodes,
    },
  );
});

test("an approval reaches Needs you, and its answer the agent", async () => {
  // The person is looking at something else: the request has to reach them in the sidebar.
  await timeOpen(page, smallThread, "echo: start Short thread");
  const needsYou = page.getByTestId("overview-needs-you");
  const raised: number[] = [];
  const answered: number[] = [];
  for (let i = 0; i < REPEATS; i++) {
    await expect(needsYou).not.toContainText("1");
    const start = performance.now();
    await rpc.request("thread.send", {
      threadId: sendThread,
      input: { text: `/approve ${i}` },
      clientMessageId: crypto.randomUUID(),
    });
    await expect(needsYou).toContainText("1", { timeout: 30_000 });
    raised.push(performance.now() - start);

    await timeOpen(page, sendThread, `/approve ${i}`);
    const card = page.getByTestId("approval-card");
    const allow = card.getByRole("button", { name: /^Allow/ }).first();
    await expect(allow).toBeVisible();
    const from = performance.now();
    await allow.click();
    await expect(transcript(page).getByText(`echo: /approve ${i}`)).toBeVisible({
      timeout: 30_000,
    });
    answered.push(performance.now() - from);
    await timeOpen(page, smallThread, "echo: start Short thread");
  }
  record("approval-raised", "An approval request until it shows under Needs you", "ms", raised);
  record("approval-answered", "Allow an approval until the agent's reply", "ms", answered);
});

test(`launch on a phone with ${SIDEBAR_THREADS + 4} threads`, async () => {
  const samples: number[] = [];
  const details: Array<{
    http: number;
    socket: number;
    ms: number;
    files: number;
    largest: string;
    largestSocket: string;
  }> = [];
  for (let i = 0; i < Math.min(REPEATS, 3); i++) {
    // A new context each time: nothing cached, as a first launch.
    const phone = await newPage(PHONE);
    const session = await phone.page.context().newCDPSession(phone.page);
    await session.send("Network.enable");
    let http = 0;
    const urls = new Map<string, string>();
    const files: Array<[string, number]> = [];
    session.on("Network.requestWillBeSent", (event) => {
      urls.set(event.requestId, event.request.url);
    });
    session.on("Network.loadingFinished", (event) => {
      http += event.encodedDataLength;
      const name = (urls.get(event.requestId) ?? "?").split("/").at(-1)!.split("?")[0]!;
      files.push([name.replace(/-[\w-]{8}(\.\w+)$/, "$1") || "/", event.encodedDataLength]);
    });
    link.takeBytesDown();
    const start = performance.now();
    const caughtUp = phone.wire.caughtUp();
    await openThroughLink(phone.page, `/t/${smallThread}`);
    await expect(transcript(phone.page).getByText("echo: start Short thread")).toBeVisible({
      timeout: 60_000,
    });
    await caughtUp;
    // Whatever else the launch asks for arrives within this quiet stretch.
    await phone.page.waitForTimeout(2_000);
    const socket = phone.wire.takeBytes();
    // Everything the link carried to the phone, as it was on the wire: files and socket.
    samples.push(link.takeBytesDown());
    details.push({
      http,
      socket,
      ms: performance.now() - start - 2_000,
      files: files.length,
      largest: files
        .toSorted((a, b) => b[1] - a[1])
        .slice(0, Number(process.env.GRAM_PERF_FILES ?? 4))
        .map(([name, size]) => `${name} ${Math.round(size / 1024)} KB`)
        .join(", "),
      largestSocket: phone.wire.takeLargest(),
    });
    await phone.page.close();
  }
  record(
    "phone-launch",
    `Launch on a phone with ${SIDEBAR_THREADS + 4} threads`,
    "bytes",
    samples,
    {
      httpKilobytes: round(median(details.map((d) => d.http)) / 1024),
      socketKilobytesInflated: round(median(details.map((d) => d.socket)) / 1024),
      unthrottledMs: round(median(details.map((d) => d.ms))),
      files: details[0]!.files,
      largestFiles: details[0]!.largest,
      largestSocketAnswers: details[0]!.largestSocket,
    },
  );
});

const fileList = (list: Array<[string, number]>) =>
  list.map(([name, size]) => `${name} ${Math.round(size / 1024)} KB`).join(", ");

test("launch on a phone over slow 3G", async () => {
  // One sample: with nothing cached, the app's own files are most of a minute or more.
  const phone = await newPage(PHONE);
  const session = await phone.page.context().newCDPSession(phone.page);
  await session.send("Network.enable");
  const urls = new Map<string, string>();
  const files: Array<[string, number]> = [];
  session.on("Network.requestWillBeSent", (event) => {
    urls.set(event.requestId, event.request.url);
  });
  session.on("Network.loadingFinished", (event) => {
    const name = (urls.get(event.requestId) ?? "?").split("/").at(-1)!.split("?")[0]!;
    files.push([name.replace(/-[\w-]{8}(\.\w+)$/, "$1") || "/", event.encodedDataLength]);
  });
  link.set(SLOW_3G);
  link.takeBytesDown();
  const start = performance.now();
  await openThroughLink(phone.page, `/t/${smallThread}`);
  await expect(transcript(phone.page).getByText("echo: start Short thread")).toBeVisible({
    timeout: 500_000,
  });
  await painted(phone.page);
  const before = files.length;
  record(
    "phone-launch-slow",
    "Launch on a phone over slow 3G, nothing cached",
    "ms",
    [performance.now() - start],
    // In the order they finished: what the first sight of the thread waited behind.
    { filesBefore: before, arrivedBefore: fileList(files) },
  );
  // What the launch goes on to fetch unasked, until the link has been quiet for five seconds.
  let bytes = link.takeBytesDown();
  for (let quiet = 0; quiet < 5;) {
    await phone.page.waitForTimeout(1_000);
    const more = link.takeBytesDown();
    bytes += more;
    quiet = more > 2_000 ? 0 : quiet + 1;
  }
  record("phone-launch-slow-bytes", "Data a phone's launch uses over slow 3G", "bytes", [bytes], {
    files: files.length,
    arrivedAfter: fileList(files.slice(before)),
  });
  link.set(UNLIMITED);
  await phone.page.close();
});

test("reconnect on a phone over slow 3G", async () => {
  const phone = await newPage(PHONE);
  // Remembers the page's sockets, so the test can cut them as a dropped connection does.
  await phone.page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    (window as unknown as { gramPerfSockets: WebSocket[] }).gramPerfSockets = sockets;
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    };
  });
  await openThroughLink(phone.page, `/t/${openThread}`);
  await expect(
    transcript(phone.page)
      .getByText(replyOf(openTurns - 1))
      .last(),
  ).toBeVisible({
    timeout: 120_000,
  });
  await phone.page.waitForTimeout(1_000);

  const measure = async () => {
    const samples: number[] = [];
    const bytes: number[] = [];
    phone.wire.takeLargest();
    for (let i = 0; i < REPEATS; i++) {
      link.takeBytesDown();
      // Back in touch: the open thread has caught up and the list of threads has arrived again.
      const back = Promise.all([phone.wire.caughtUp(), phone.wire.threadList()]);
      const start = performance.now();
      await phone.page.evaluate(() => {
        const sockets = (window as unknown as { gramPerfSockets: WebSocket[] }).gramPerfSockets;
        for (const socket of sockets.splice(0)) socket.close();
      });
      await back;
      await painted(phone.page);
      samples.push(performance.now() - start);
      await phone.page.waitForTimeout(1_500);
      bytes.push(link.takeBytesDown());
    }
    return { samples, bytes, largest: phone.wire.takeLargest() };
  };
  const fast = await measure();
  link.set(SLOW_3G);
  const slow = await measure();
  link.set(UNLIMITED);
  record("phone-reconnect", "Reconnect on a phone over slow 3G", "ms", slow.samples, {
    wireKilobytes: round(median(slow.bytes) / 1024),
    unthrottledMs: round(median(fast.samples)),
    largestSocketAnswers: slow.largest,
  });
  await phone.page.close();
});

const OUTAGES_MS = [500, 2_000, 5_000, 12_000, 500, 2_000, 5_000, 12_000];
test("come back after the network drops", async () => {
  const phone = await newPage(PHONE);
  await openThroughLink(phone.page, `/t/${openThread}`);
  await expect(
    transcript(phone.page)
      .getByText(replyOf(openTurns - 1))
      .last(),
  ).toBeVisible({ timeout: 120_000 });
  await phone.page.waitForTimeout(1_000);
  // How long after the network is back the page is in touch again; a page that isn't within
  // 30 s counts as not having come back.
  const GIVE_UP_MS = 30_000;
  /**
   * `told`: the device itself lost the network, so the browser says `offline` and then `online`,
   * as a phone does leaving and finding a signal. Otherwise only the way to the server is gone,
   * as behind a router that lost its uplink, and the page has nothing to go by but its retries.
   */
  const measure = async (told: boolean) => {
    const waits: number[] = [];
    let back = 0;
    for (const outage of OUTAGES_MS) {
      link.outage(true);
      if (told) await phone.page.context().setOffline(true);
      await phone.page.waitForTimeout(outage);
      const caughtUp = Promise.all([phone.wire.caughtUp(), phone.wire.threadList()]).then(
        () => true,
      );
      const start = performance.now();
      link.outage(false);
      if (told) await phone.page.context().setOffline(false);
      const made = await Promise.race([
        caughtUp,
        new Promise<false>((done) => setTimeout(() => done(false), GIVE_UP_MS)),
      ]);
      if (made) {
        back++;
        waits.push(performance.now() - start);
      } else waits.push(GIVE_UP_MS);
      await phone.page.waitForTimeout(1_500);
    }
    return { waits, back };
  };
  const detail = (run: { waits: number[]; back: number }) => ({
    cameBack: `${run.back} of ${OUTAGES_MS.length}`,
    worstMs: round(Math.max(...run.waits)),
    outagesMs: OUTAGES_MS.join(", "),
  });
  const untold = await measure(false);
  record(
    "outage-recovery",
    "Back in touch after the way to the server returns",
    "ms",
    untold.waits,
    detail(untold),
  );
  const told = await measure(true);
  record(
    "outage-recovery-online",
    "Back in touch after the device's network returns",
    "ms",
    told.waits,
    detail(told),
  );
  expect(untold.back + told.back, "every outage is recovered from").toBe(OUTAGES_MS.length * 2);
  await phone.page.close();
});

test("attach a terminal over slow 3G", async () => {
  // Its own page, through the link.
  const linked = await newPage({ viewport: { width: 1440, height: 900 } });
  await openThroughLink(linked.page, "/");
  await timeOpen(linked.page, terminalThread, "echo: start Terminal thread");
  const panel = linked.page.getByTestId("right-panel");
  if (!(await panel.isVisible())) {
    await linked.page.getByRole("button", { name: "Show right panel" }).click();
  }
  await panel.getByRole("tab", { name: "Terminal", exact: true }).click();
  const terminal = panel.getByTestId("terminal").first();
  await expect(terminal.getByTestId("terminal-surface").locator("canvas")).toBeVisible();
  await terminal.getByTestId("terminal-surface").click();
  // Printed by the shell from arithmetic, so the echoed command line can't match the marker.
  await linked.page.keyboard.type(`seq 1 ${TERMINAL_LINES}; echo done-$((6*7))-lines`);
  await linked.page.keyboard.press("Enter");
  await expect(terminalText(terminal)).toContainText("done-42-lines", { timeout: 60_000 });

  const measure = async () => {
    const samples: number[] = [];
    const bytes: number[] = [];
    linked.wire.takeLargest();
    for (let i = 0; i < REPEATS; i++) {
      await timeOpen(linked.page, smallThread, "echo: start Short thread");
      await linked.page.waitForTimeout(500);
      link.takeBytesDown();
      const row = threadRow(linked.page, terminalThread);
      const start = performance.now();
      await row.click();
      await expect(
        terminalText(linked.page.getByTestId("right-panel").getByTestId("terminal").first()),
      ).toContainText("done-42-lines", { timeout: 120_000 });
      await painted(linked.page);
      samples.push(performance.now() - start);
      await linked.page.waitForTimeout(500);
      bytes.push(link.takeBytesDown());
    }
    return { samples, bytes, largest: linked.wire.takeLargest() };
  };
  const fast = await measure();
  link.set(SLOW_3G);
  const slow = await measure();
  link.set(UNLIMITED);
  record(
    "terminal-attach",
    `Attach a terminal with ${thousands(TERMINAL_LINES)} lines over slow 3G`,
    "ms",
    slow.samples,
    {
      wireKilobytes: round(median(slow.bytes) / 1024),
      unthrottledMs: round(median(fast.samples)),
      largestSocketAnswers: slow.largest,
    },
  );
  await linked.page.close();
});

// Last: it makes a workspace, and the launch scenarios above measure a window without one.
test("send a task to a running orchestrator", async () => {
  const fresh = await newPage({ viewport: { width: 1440, height: 900 } });
  const on = fresh.page;
  on.setDefaultTimeout(30_000);
  await h.open(on, "/new-workspace");
  const sheet = on.getByRole("form", { name: "New workspace" });
  await sheet.getByRole("checkbox", { name: /web/ }).click();
  await expect(sheet.getByTestId("new-workspace-repo")).toHaveText("web");
  await sheet.getByLabel("What should it work on?").fill("Plan the perf notes");
  await sheet.getByRole("button", { name: /^Start/ }).click();
  await expect(on.getByTestId("pane-role")).toHaveText("Orchestrator", { timeout: 60_000 });
  await expect(transcript(on).getByText("echo: Plan the perf notes")).toBeVisible({
    timeout: 60_000,
  });
  const samples: number[] = [];
  const server: number[] = [];
  for (let i = 0; i < Math.min(REPEATS, 3); i++) {
    const text = `Write perf note ${i}`;
    // The New form on Team, its workspace's orchestrator running.
    await on.goto(`${h.origin_url()}/new-task`);
    await expect(on.getByRole("button", { name: /Send to team/ })).toBeVisible();
    await on.getByLabel("What needs doing").fill(text);
    const answered = fresh.wire.answered("workspace.startTask");
    const start = performance.now();
    await on.getByRole("button", { name: /Send to team/ }).click();
    void answered.then(() => server.push(performance.now() - start));
    // The orchestrator has it and answers on screen.
    await expect(transcript(on).getByText(`echo: ${text}`)).toBeVisible({ timeout: 120_000 });
    samples.push(performance.now() - start);
  }
  record("task-send", "Send a task to a running orchestrator until its reply", "ms", samples, {
    // The server's share: the preflight check and the hand-over.
    startTaskAnsweredMs: round(median(server)),
  });
  await on.close();
});
