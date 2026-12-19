import { isNotImplemented } from "../errors";
import { run, type RpcContext } from "../rpc-client";
import type { ComposerApi } from "./types";

/** `ComposerApi` over the RPC client. */
export const composerRpc = ({ client }: RpcContext): ComposerApi => ({
  paletteFilters: (threadId, query) => run(client["palette.filters"]({ threadId, query })),
  describeCompanionSkin: (threadId, description) =>
    run(client["companion.describeSkin"]({ threadId, description })),
  uploadAttachment: (target, file) => run(client["attachment.upload"]({ ...target, ...file })),
  readAttachment: (threadId, path) => run(client["attachment.read"]({ threadId, path })),
  threadHydrate: async (threadId, options = {}) => {
    try {
      return await run(
        client["thread.hydrate"]({
          threadId,
          ...(options.includeRecap === undefined ? {} : { includeRecap: options.includeRecap }),
          ...(options.includeSuggestions === undefined
            ? {}
            : { includeSuggestions: options.includeSuggestions }),
        }),
      );
    } catch (error) {
      if (!isNotImplemented(error)) throw error;
      const [browserStatus, stashes, promptHistory, recap, suggestions] = await Promise.all([
        run(client["thread.browserStatus"]({ threadId })),
        run(client["thread.stash.list"]({ threadId })).then((result) => result.stashes),
        run(client["thread.promptHistory"]({ threadId })).then((result) => result.prompts),
        options.includeRecap
          ? run(client["thread.recap"]({ threadId }))
          : Promise.resolve(undefined),
        options.includeSuggestions
          ? run(client["thread.suggestions"]({ threadId }))
          : Promise.resolve(undefined),
      ]);
      return {
        browserStatus,
        stashes,
        promptHistory,
        ...(recap === undefined ? {} : { recap }),
        ...(suggestions === undefined ? {} : { suggestions }),
      };
    }
  },
  promptHistory: async (threadId, limit) =>
    (
      await run(
        client["thread.promptHistory"](limit === undefined ? { threadId } : { threadId, limit }),
      )
    ).prompts,
  listStashes: async (threadId) => (await run(client["thread.stash.list"]({ threadId }))).stashes,
  stashDraft: (threadId, { id, text, attachments }) =>
    run(client["thread.stash.add"]({ id, threadId, text, attachments })),
  takeStash: (threadId, stashId) => run(client["thread.stash.take"]({ threadId, stashId })),
  removeStash: (threadId, stashId, keep = []) =>
    run(
      client["thread.stash.remove"]({
        threadId,
        stashId,
        ...(keep.length > 0 ? { keep: [...keep] } : {}),
      }),
    ),
  threadRecap: (threadId) => run(client["thread.recap"]({ threadId })),
  threadCatchUp: (threadId) => run(client["thread.catchUp"]({ threadId })),
  threadWhyStuck: (threadId) => run(client["thread.whyStuck"]({ threadId })),
  threadSuggestions: (threadId) => run(client["thread.suggestions"]({ threadId })),
  requestReplies: (threadId, requestId) => run(client["request.replies"]({ threadId, requestId })),
  requestNoticeTitle: (threadId, requestId, count) =>
    run(client["request.noticeTitle"]({ threadId, requestId, count })),
  recordHelperEvent: (event) => run(client["helper.recordEvent"](event)),
});
