import type { GramUIMessage, Thread } from "@gram/contracts";

/** One message of a thread seeded into the mock (`simulateThread`), with the calls before its text. */
export interface SeededMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly tools?: readonly {
    readonly name: string;
    readonly input?: unknown;
    readonly output: unknown;
  }[];
}

/** The worker a seeded thread is: its orchestrator, its brief and who asked for it. */
export interface SeededWorker {
  readonly brief: string;
  readonly orchestrator: Pick<Thread, "id" | "title">;
  readonly askedBy?: { readonly threadId: Thread["id"]; readonly title: string } | undefined;
}

/**
 * A seeded thread's conversation as the mock keeps it: a worker's brief first, then each message,
 * its finished calls before its text.
 */
export const seededMessages = (
  id: string,
  at: number,
  said: readonly SeededMessage[],
  worker: SeededWorker | undefined,
): GramUIMessage[] => [
  ...(worker === undefined
    ? []
    : [
        {
          id: `${id}-brief`,
          role: "user" as const,
          metadata: { createdAt: at },
          parts: [
            {
              type: "data-thread-origin" as const,
              data: {
                threadId: worker.orchestrator.id,
                title: worker.orchestrator.title,
                depth: 1,
                role: "orchestrator" as const,
                mode: "queue" as const,
                ...(worker.askedBy === undefined ? {} : { askedBy: worker.askedBy }),
              },
            },
            { type: "text" as const, text: worker.brief },
          ],
        },
      ]),
  ...said.map((message, index): GramUIMessage => ({
    id: `${id}-m${index}`,
    role: message.role,
    metadata: { createdAt: at },
    parts: [
      ...(message.tools ?? []).map((tool, call): GramUIMessage["parts"][number] => ({
        type: "dynamic-tool",
        toolName: tool.name,
        toolCallId: `${id}-m${index}-t${call}`,
        state: "output-available",
        input: tool.input ?? {},
        output: tool.output,
      })),
      ...(message.text === "" ? [] : [{ type: "text" as const, text: message.text }]),
    ],
  })),
];
