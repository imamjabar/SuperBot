import { TASK_BRIEF_STEP_DETAIL_MAX, TASK_BRIEF_STEP_TITLE_MAX, TASK_BRIEF_STEPS_MAX, TASK_BRIEF_SUMMARY_MAX, TASK_BRIEF_UPDATE_MAX, TASK_STEP_STATES, } from "../../shared/task-brief.js";
export const UPDATE_TASK_TOOL_DEFINITION = {
    name: "update_task",
    description: "Keep the person's task page current. Call it when you start (summary and plan), when a step changes, and when you decide something or hit a blocker (update). Mark a step the person must act on as waiting.",
    inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
            summary: {
                type: "string",
                maxLength: TASK_BRIEF_SUMMARY_MAX,
                description: "One or two sentences in the person's language saying what you are doing.",
            },
            steps: {
                type: "array",
                maxItems: TASK_BRIEF_STEPS_MAX,
                description: "Your plan, in order. Replaces the whole list.",
                items: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        title: { type: "string", maxLength: TASK_BRIEF_STEP_TITLE_MAX, description: "Short step title." },
                        detail: { type: "string", maxLength: TASK_BRIEF_STEP_DETAIL_MAX, description: "Optional short detail." },
                        state: {
                            type: "string",
                            enum: [...TASK_STEP_STATES],
                            description: "Use waiting when the person must act on this step.",
                        },
                    },
                    required: ["title", "state"],
                },
            },
            update: {
                type: "string",
                maxLength: TASK_BRIEF_UPDATE_MAX,
                description: "One decision, milestone, or blocker to add to the top of the updates log.",
            },
        },
    },
};
