import { z } from "zod";
/** The `deliverableCheck` section of config.json. Enabled by default when unset. */
export const deliverableCheckConfigSchema = z.object({
    /** On unless false: runs one cheap helper-model second look on bot-produced deliverable files. */
    enabled: z.boolean().optional(),
}).strict();
export function deliverableCheckEnabled(cfg) {
    return cfg.deliverableCheck?.enabled !== false;
}
