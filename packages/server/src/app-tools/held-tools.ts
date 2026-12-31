/**
 * The only tools of Gram's own a thread whose sessions run no commands is given, listed and called
 * (`ThreadProfile.commands`): what its person sees of it, what it waits on, and its connectors. None
 * runs a program, reads a machine's files freely, reaches the network or starts a thread, and a
 * tool added later isn't one of them until it is named here. `send_file` holds such a thread to its
 * own folder.
 */
export const HELD_APP_TOOLS: ReadonlySet<string> = new Set([
  "set_title",
  "set_plan",
  "mark_chapter",
  "mark_completed",
  "set_unread",
  "notify_user",
  "message_user",
  "wait_on_user",
  "resolve_wait",
  "list_waits",
  "wrap_up",
  "connectors_status",
  "reconnect_connector",
  "send_file",
]);
