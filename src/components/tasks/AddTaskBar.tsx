import { useState, type FormEvent } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { createTaskFromInput, openTaskThread } from "@/lib/tasks";
import { useStore } from "@/state/store";

export function AddTaskBar() {
  const { state, dispatch } = useStore();
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const created = await createTaskFromInput(trimmed);
      setText("");
      const targetBot = state.bots.find((candidate) => candidate.id === created.botId);
      openTaskThread(
        dispatch,
        targetBot ?? { id: created.botId, threadId: created.threadId },
        created.threadId,
        { kind: "tasks" },
      );
    } catch (error) {
      dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  const canSend = text.trim().length > 0 && !submitting;

  return (
    <form
      onSubmit={(event) => { void submit(event); }}
      data-testid="add-task-bar"
      className="mx-auto w-full max-w-2xl px-4 pb-4 pt-2 md:px-6"
    >
      <div className="flex items-center gap-2 rounded-full border border-hairline/70 bg-composer py-1.5 pl-4 pr-1.5 shadow-sm focus-within:border-focus">
        <input
          type="text"
          value={text}
          disabled={submitting}
          onChange={(event) => setText(event.target.value)}
          placeholder={t("tasks.addPlaceholder")}
          aria-label={t("tasks.addPlaceholder")}
          className="min-w-0 flex-1 bg-transparent text-body-sm text-ink placeholder:text-ink-tertiary focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t("tasks.addSubmit")}
          title={t("tasks.addSubmit")}
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors",
            canSend
              ? "bg-accent text-accent-ink hover:brightness-110"
              : "bg-ink/[0.06] text-ink-tertiary",
          )}
        >
          {submitting ? <Loader2 size={15} className="animate-spin" /> : <ArrowUp size={16} />}
        </button>
      </div>
    </form>
  );
}
