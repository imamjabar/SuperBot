/** The bot that opened a thread on itself or a teammate. */
export interface TaskOpenedBy {
  botId: string;
  name: string;
  /** A report-back job's logical id (its coordinator assignment): one per job, kept across its turns, steers, duplicate
   * sends and restarts. Never a request or turn id: the person's message it answers is `requestMessageId`. */
  delegationId?: string;
  /** What kind of conversation the opener made this: "pair" is the one
   * durable conversation between two bots; "work" closes itself once its
   * result has been reported. */
  kind?: "pair" | "work";
  /** coordinate_bots opened it with thread "new" for one hand-off: it closes, and leaves the sidebar, once its result is
   * back (server/host/finished-work.ts). start_thread never sets it, and a post_to_thread into the thread takes it off. */
  oneShot?: true;
  /** The burst this thread is one part of: it is listed under that burst's card. */
  burstId?: string;
  /** The opener's own conversation this "work" thread was opened from.
   * Everything that conversation later sends this bot continues here. */
  threadId?: string;
  /** A job the bot opened on itself with report_back: its progress updates and its result go back to `threadId`. */
  reportsBack?: true;
  /** The person's message in `threadId` that this job answers; its updates and its result quote it there. */
  requestMessageId?: string;
  /** A long research job: up to DEEP_JOB_TOOL_CALLS tool calls; its notes table and a long report go to the chat as files. */
  deep?: true;
  /** A parallel room job's thread: `threadId` is the room thread it came from, and the member must stay in that room. */
  roomLane?: true;
  /** Security invariant: harness-set only when the opening turn could use the owner's lent computer. */
  forOwner?: true;
  at: number;
}

/** The bot that closed a thread it opened (or one of its own). */
export interface TaskClosedBy {
  botId: string;
  name: string;
  at: number;
}

/** The completed message whose visible history seeded an independent conversation. */
export interface ForkOrigin {
  threadId: string;
  messageId: string;
}
