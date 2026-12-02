import { run, type RpcContext } from "../rpc-client";
import type { StartFromApi } from "./types";

/** `StartFromApi` over the RPC client. */
export const startFromRpc = ({ client }: RpcContext): StartFromApi => ({
  startFromSearch: ({ projectRoot, query, repo, number }) =>
    run(
      client["startFrom.search"]({
        projectRoot,
        query,
        ...(repo === undefined ? {} : { repo }),
        ...(number === undefined ? {} : { number }),
      }),
    ),
  startFromIssue: (projectRoot, repo, number) =>
    run(client["startFrom.issue"]({ projectRoot, repo, number })),
  assignedIssues: () => run(client["issues.assigned"](undefined)),
});
