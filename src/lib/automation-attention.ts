import { isRoutineProblemRun, type RoutineRun } from "@/lib/routines";

export function hasUnseenAutomationProblem(sources: {
  routines: readonly { id: string; botId: string }[];
  webhooks: readonly { id: string; botId: string }[];
  appTriggers?: readonly { id: string; botId: string }[];
  runs: readonly RoutineRun[];
  bots: readonly { id: string }[];
}): boolean {
  const botIds = new Set(sources.bots.map((bot) => bot.id));
  const ids = new Set<string>();
  for (const routine of sources.routines) if (botIds.has(routine.botId)) ids.add(routine.id);
  for (const webhook of sources.webhooks) if (botIds.has(webhook.botId)) ids.add(webhook.id);
  for (const trigger of sources.appTriggers ?? []) if (botIds.has(trigger.botId)) ids.add(trigger.id);
  return sources.runs.some((run) => ids.has(run.routineId) && isRoutineProblemRun(run) && !run.seenAt);
}
