import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import type { Coordinator } from "./coordinator.ts";
import { mainThread } from "./main-thread.ts";
import type { Store, TaskPatch, TaskRecord } from "./store.ts";
import { isTaskThread } from "./task-status.ts";

export const TASK_MIGRATION_MARKER = "tasks-migrated-v1";

export interface TaskMigrationBot {
  id: string;
  threadId?: string;
  mainThreadChoice?: string;
  tasks?: readonly TaskRecord[];
}

export interface TaskMigrationInput {
  bots: readonly TaskMigrationBot[];
  oneMainChat: boolean;
  now: number;
  jobFinished?(task: TaskRecord): boolean;
}

export interface TaskMigrationChange {
  botId: string;
  threadId: string;
  kind: "task" | "archive";
  patch: Pick<TaskPatch, "task" | "resolvedAt" | "resolvedBy" | "archivedAt">;
}

export function planTaskMigration(input: TaskMigrationInput): TaskMigrationChange[] {
  const changes: TaskMigrationChange[] = [];
  for (const bot of input.bots) {
    const tasks = bot.tasks ?? [];
    const nonTasks = tasks.filter((task) => !isTaskThread(task));
    const mainId = mainThread(nonTasks.length ? nonTasks : tasks, bot.threadId, bot.mainThreadChoice);

    for (const task of tasks) {
      if (task.openedBy?.reportsBack) {
        const patch: TaskMigrationChange["patch"] = {};
        if (task.task !== true) patch.task = true;
        if (task.resolvedAt === undefined) {
          if (task.closedBy !== undefined) {
            patch.resolvedAt = task.closedBy.at ?? task.updatedAt ?? task.createdAt ?? input.now;
            patch.resolvedBy = "bot";
          } else if (input.jobFinished?.(task) === true) {
            patch.resolvedAt = task.updatedAt ?? task.createdAt ?? input.now;
            patch.resolvedBy = "bot";
          }
        }
        if (Object.keys(patch).length > 0) {
          changes.push({ botId: bot.id, threadId: task.threadId, kind: "task", patch });
        }
        continue;
      }

      if (!input.oneMainChat) continue;
      if (task.threadId === mainId) continue;
      if (task.task === true) continue;
      if (task.openedBy?.kind === "work") continue;
      if (task.routineRunId) continue;
      if (task.pinned === true) continue;
      if (task.archivedAt !== undefined) continue;
      if (task.inbox === true) continue;

      changes.push({ botId: bot.id, threadId: task.threadId, kind: "archive", patch: { archivedAt: input.now } });
    }
  }
  return changes;
}

export interface TaskBootMigrationDeps {
  dataDir: string;
  store: Pick<Store, "bots" | "patchTask" | "messagesFor">;
  oneMainChat: boolean;
  coordinator?: Pick<Coordinator, "node">;
  now?: () => number;
  log?: (line: string) => void;
}

export function runTaskBootMigration(deps: TaskBootMigrationDeps): { ran: boolean; tasksMarked: number; archived: number } {
  const marker = join(deps.dataDir, TASK_MIGRATION_MARKER);
  if (existsSync(marker)) return { ran: false, tasksMarked: 0, archived: 0 };

  const now = (deps.now ?? Date.now)();
  const jobFinished = (task: TaskRecord): boolean => {
    const delegationId = task.openedBy?.delegationId;
    if (!delegationId) return false;
    const node = deps.coordinator?.node(delegationId);
    if (node) return node.status === "completed" && node.question === undefined && !(node.cards && node.cards.length > 0);
    // Assignments older than the coordinator's 30-day prune window still leave their result row in the parent chat.
    const parentThreadId = task.openedBy?.threadId;
    if (!parentThreadId) return false;
    return deps.store.messagesFor(parentThreadId).some(
      (message) => message.roomRequest?.id === delegationId && message.roomRequest.phase === "result" && message.tool?.ok === true,
    );
  };

  const changes = planTaskMigration({ bots: deps.store.bots, oneMainChat: deps.oneMainChat, now, jobFinished });
  let tasksMarked = 0;
  let archived = 0;
  for (const change of changes) {
    deps.store.patchTask(change.botId, change.threadId, change.patch);
    if (change.kind === "task") tasksMarked += 1;
    else archived += 1;
  }

  mkdirSync(deps.dataDir, { recursive: true });
  writeFileAtomic(marker, "Report-back threads migrated to tasks and extra non-main threads archived.\n", { mode: 0o600 });
  if (tasksMarked > 0 || archived > 0) {
    (deps.log ?? console.log)(`[tasks] boot migration: ${tasksMarked} task(s) updated, ${archived} thread(s) archived`);
  }
  return { ran: true, tasksMarked, archived };
}
