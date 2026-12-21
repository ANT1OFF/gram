import { createBrowserViewMock } from "./browser-view/mock";
import { createComputerViewMock } from "./computer-view/mock";
import { createHostedCompanionMock } from "./hosted-companion/mock";

/** What the mock server only shows: an agent's page, its private screen, and a hosted companion. */
export const createViewMocks = () => ({
  ...createBrowserViewMock(),
  ...createComputerViewMock(),
  ...createHostedCompanionMock(),
});
