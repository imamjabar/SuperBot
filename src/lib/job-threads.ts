export interface JobThreadLike {
  title?: string;
  task?: boolean;
  openedBy?: {
    botId?: string;
    reportsBack?: boolean;
  } | null;
}

export function isTaskThread(task: JobThreadLike | null | undefined): boolean {
  return Boolean(task && (task.task === true || task.openedBy?.reportsBack === true));
}

export function isOwnJobThread(
  task: JobThreadLike | null | undefined,
  botId: string | null | undefined,
): boolean {
  if (!task || task.task === true) return false;
  return Boolean(task.openedBy?.reportsBack && botId && task.openedBy.botId === botId);
}
