import { createFileRoute, Navigate } from "@tanstack/react-router";

import { useThreadsPath } from "@/embed/store";
import { ThreadsPage } from "@/threads/threads-page";

export const Route = createFileRoute("/threads")({ component: ThreadsRoute });

function ThreadsRoute() {
  const at = useThreadsPath();
  return at === "/threads" ? <ThreadsPage /> : <Navigate to={at} search replace />;
}
