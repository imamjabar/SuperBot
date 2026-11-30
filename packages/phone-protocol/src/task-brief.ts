export const TASK_BRIEF_SUMMARY_MAX = 400;
export const TASK_BRIEF_STEPS_MAX = 12;
export const TASK_BRIEF_STEP_TITLE_MAX = 120;
export const TASK_BRIEF_STEP_DETAIL_MAX = 300;
export const TASK_BRIEF_UPDATE_MAX = 300;
export const TASK_BRIEF_UPDATES_MAX = 30;
export const TASK_STEP_STATES = ["done", "active", "waiting", "pending"] as const;

/** What a task is for and how far it has got, written by the bot that owns it. */
export interface TaskBrief {
  /** One or two sentences: what the bot is doing for the person, in the person's language. */
  summary?: string;
  /** The bot's plan, in order. */
  steps?: TaskStep[];
  /** Decisions and updates, newest first, at most 30 kept. */
  updates?: TaskUpdate[];
  updatedAt: number;
}

export interface TaskStep {
  title: string;
  detail?: string;
  state: (typeof TASK_STEP_STATES)[number];
}

export interface TaskUpdate {
  text: string;
  at: number;
}
