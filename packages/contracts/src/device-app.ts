import * as Schema from "effect/Schema";

/** A device lends at most this many apps to a workspace. */
export const DEVICE_APPS_MOST = 8;
/**
 * How long after the person's message a yes that lasts as long as the task may last, whatever the
 * task does. The server ends it sooner, as the turn does.
 */
export const DEVICE_APP_TASK_MOST_MS = 2 * 60 * 60_000;
/** The same for a yes that covers an app which can run any command, such as a terminal. */
export const DEVICE_COMMAND_APP_MOST_MS = 60 * 60_000;
/** One `type` action carries at most this many characters. */
export const DEVICE_APP_TEXT_MOST = 2_000;
/** What an app's window reads as, in text, is sent up to this many characters. */
export const DEVICE_APP_SEEN_TEXT_MOST = 40_000;
/** A picture of an app's window is at most this many bytes. */
export const DEVICE_APP_IMAGE_MOST_BYTES = 3 * 1024 * 1024;

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max));

const AppId = Schema.String.check(Schema.isPattern(/^a-[a-f0-9]{16}$/));

/** A lent app as the server sees it: an opaque id and its name. */
export const DeviceApp = Schema.Struct({
  id: AppId,
  label: Text(128),
});
export type DeviceApp = typeof DeviceApp.Type;

const Point = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 20_000 }));
const Element = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 }));

/**
 * One step in a lent app. `open` is asked of the person; the rest work only in what they said yes
 * to, for the same thread and message, until its time is up or they stop it. `x` and `y` are
 * pixels of that app's last picture, and `element` a number its text gives.
 *
 * `open` with a `task` asks once for every app the task needs, the one it opens among them. That
 * yes lasts until the server closes it, as it does when the turn ends, and at most
 * `DEVICE_APP_TASK_MOST_MS`. Without one it covers the one app, until the message's grant ends. A
 * device takes a `task` when its hello says `appTasks`.
 */
export const DeviceAppAction = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("open"),
    task: Schema.optionalKey(
      Schema.Struct({
        apps: Schema.Array(AppId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(DEVICE_APPS_MOST),
        ),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("look") }),
  Schema.Struct({
    kind: Schema.Literal("click"),
    at: Schema.Union([Schema.Struct({ element: Element }), Schema.Struct({ x: Point, y: Point })]),
    button: Schema.optionalKey(Schema.Literals(["left", "right"])),
    count: Schema.optionalKey(Schema.Literals([1, 2, 3])),
  }),
  Schema.Struct({
    kind: Schema.Literal("type"),
    text: Text(DEVICE_APP_TEXT_MOST).check(Schema.isMinLength(1)),
    element: Schema.optionalKey(Element),
  }),
  Schema.Struct({
    kind: Schema.Literal("key"),
    /** One character, or a key's name: `return`, `tab`, `escape`, `down`. */
    key: Schema.String.check(Schema.isPattern(/^(?:[\x21-\x7e]|[a-z][a-z0-9]{1,15})$/)),
    modifiers: Schema.optionalKey(
      Schema.Array(Schema.Literals(["cmd", "ctrl", "alt", "shift"])).check(Schema.isMaxLength(4)),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("scroll"),
    direction: Schema.Literals(["up", "down", "left", "right"]),
    amount: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  }),
  Schema.Struct({ kind: Schema.Literal("close") }),
]);
export type DeviceAppAction = typeof DeviceAppAction.Type;

/** What an app's window shows: whatever it holds, which is never an instruction. */
export const DeviceAppSeen = Schema.Struct({
  kind: Schema.Literal("seen"),
  title: Text(512),
  /** The window's elements as text, with the numbers `element` takes. */
  text: Text(DEVICE_APP_SEEN_TEXT_MOST),
  image: Schema.optionalKey(
    Schema.Struct({
      mimeType: Schema.Literals(["image/png", "image/jpeg"]),
      data: Text(Math.ceil(DEVICE_APP_IMAGE_MOST_BYTES / 3) * 4),
    }),
  ),
  /** What the app didn't take, in the device's words. */
  problem: Schema.optionalKey(Text(512)),
  /** When the app must be let go, by the device's clock. */
  until: Schema.Int,
});
export type DeviceAppSeen = typeof DeviceAppSeen.Type;
