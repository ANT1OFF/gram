import { ShellThread, type ShellPageProps } from "gram-web";
import { useState } from "react";

/** A page of the app's with a thread as a plain chat, and a switch to everything the agent did. */
export function PlainChat({ params }: ShellPageProps) {
  const [view, setView] = useState<"simple" | "detailed">("simple");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <button
        type="button"
        className="self-end p-2"
        onClick={() => setView(view === "simple" ? "detailed" : "simple")}
      >
        {view === "simple" ? "Show details" : "Show less"}
      </button>
      <ShellThread
        threadId={params["threadId"] ?? ""}
        view={view}
        onShowDetails={() => setView("detailed")}
      />
    </div>
  );
}

/** A chat whose agent sends its answers, and one whose agent stopped without a word. */
export const PLAIN_CHATS = [
  {
    id: "page-answered",
    title: "Open orders",
    messages: [
      { role: "user" as const, text: "How many orders are open?" },
      {
        role: "assistant" as const,
        text: "I've told them.",
        tools: [
          { name: "Bash", input: { command: "orders --open --count" }, output: "42" },
          {
            name: "mcp__gram__message_user",
            input: { text: "**42 orders** are open. Three of them are late." },
            output: "ok",
          },
        ],
      },
    ],
  },
  {
    id: "page-silent",
    title: "Late orders",
    messages: [
      { role: "user" as const, text: "Which orders are late?" },
      {
        role: "assistant" as const,
        text: "",
        tools: [{ name: "Bash", input: { command: "orders --late" }, output: "3" }],
      },
    ],
  },
];
