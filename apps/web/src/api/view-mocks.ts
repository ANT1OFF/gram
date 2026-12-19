import { createBrowserViewMock } from "./browser-view/mock";
import { createComputerViewMock } from "./computer-view/mock";

/** The mock server's pictures: an agent's page in its browser, and its private screen. */
export const createViewMocks = () => ({
  ...createBrowserViewMock(),
  ...createComputerViewMock(),
});
