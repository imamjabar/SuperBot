import { z } from "zod";

/** The `deliverableCheck` section of config.json. Enabled by default when unset. */
export const deliverableCheckConfigSchema = z.object({
  /** On unless false: runs one cheap helper-model second look on bot-produced deliverable files. */
  enabled: z.boolean().optional(),
}).strict();
export type DeliverableCheckConfig = z.output<typeof deliverableCheckConfigSchema>;

export function deliverableCheckEnabled(cfg: { deliverableCheck?: DeliverableCheckConfig }): boolean {
  return cfg.deliverableCheck?.enabled !== false;
}
