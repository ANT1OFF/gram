import { createBrowserViewMock } from "./browser-view/mock";
import { createHostedCompanionMock } from "./hosted-companion/mock";

/** What the mock server only shows: an agent's page and a hosted companion. */
export const createViewMocks = () => ({
  ...createBrowserViewMock(),
  ...createHostedCompanionMock(),
});
