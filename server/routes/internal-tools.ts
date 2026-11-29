// The agents tools' internal calls that need only the capability's bot and conversation, its body and its folders: research,
// the helper models' decide and extract, SuperBot's notifications and the usage limits. Runs inside index.ts's /api/internal/ block, after the
// capability bearer is checked; each route answers its own paths and passes the rest on.
import { createEngineLimitsRoutes, type EngineLimitsDeps } from "./engine-limits.ts";
import { createHelperToolRoutes, type HelperToolContext, type HelperToolDeps } from "./helper-tools.ts";
import { createMausBotNotificationRoutes, type LiveNotificationsDeps } from "./mausbot-notifications.ts";
import { PASS } from "./table.ts";
import { createWebFetchRoutes, type WebFetchDeps } from "./web-fetch.ts";
import { createWebSearchRoutes, type WebSearchDeps } from "./web-search.ts";
import { createXResearchInternalRoutes, type XResearchDeps } from "./x-research.ts";

export function createInternalToolRoutes(deps: {
  helpers: HelperToolDeps;
  xResearch: XResearchDeps;
  notifications: LiveNotificationsDeps;
  engineLimits: EngineLimitsDeps;
  webFetch?: WebFetchDeps;
  webSearch: WebSearchDeps;
}) {
  const routes = [
    createXResearchInternalRoutes(deps.xResearch),
    createHelperToolRoutes(deps.helpers),
    createMausBotNotificationRoutes(deps.notifications),
    createEngineLimitsRoutes(deps.engineLimits),
    createWebFetchRoutes(deps.webFetch),
    createWebSearchRoutes(deps.webSearch),
  ];
  return async (ctx: HelperToolContext & { threadId: string }): Promise<typeof PASS | void> => {
    for (const route of routes) if (await route(ctx) !== PASS) return;
    return PASS;
  };
}
