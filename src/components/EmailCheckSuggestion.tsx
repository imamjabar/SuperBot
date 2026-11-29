import { useState } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, type Message } from "@/state/store";
import { ASK_PRIMARY_BUTTON, ASK_QUIET_BUTTON } from "./AskCard";

export function EmailCheckSuggestion({ threadId, message }: { threadId?: string; message: Message }) {
  const [saving, setSaving] = useState<"enable" | "notNow" | null>(null);
  const [localAnswer, setLocalAnswer] = useState<"enabled" | "notNow" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const suggestion = message.setupSuggestion?.kind === "emailCheck" ? message.setupSuggestion : undefined;
  const answer = suggestion?.answer ?? localAnswer;

  const respond = async (action: "enable" | "notNow") => {
    if (saving || !threadId) return;
    setSaving(action);
    setError(null);
    try {
      await api("/api/email-check/suggestion", {
        method: "POST",
        body: JSON.stringify({ threadId, messageId: message.id, action }),
      });
      setLocalAnswer(action === "enable" ? "enabled" : "notNow");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div data-setup-suggestion="emailCheck" className="max-w-[600px] text-body leading-relaxed text-ink">
      <p dir="auto">{t("server.emailCheckSuggestion.text")}</p>
      {answer === "enabled" ? (
        <p dir="auto" className="mt-1 text-small text-ink-secondary">{t("chat.emailCheckSuggestion.enabled")}</p>
      ) : answer === "notNow" ? (
        <p dir="auto" className="mt-1 text-small text-ink-secondary">{t("chat.emailCheckSuggestion.declined")}</p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="email-check-suggestion-enable"
            onClick={() => void respond("enable")}
            disabled={saving !== null}
            className={ASK_PRIMARY_BUTTON}
          >
            {saving === "enable" ? <Loader2 size={14} className="animate-spin" /> : t("chat.emailCheckSuggestion.turnOn")}
          </button>
          <button
            type="button"
            data-testid="email-check-suggestion-not-now"
            onClick={() => void respond("notNow")}
            disabled={saving !== null}
            className={cn(ASK_QUIET_BUTTON, "my-0")}
          >
            {saving === "notNow" ? <Loader2 size={14} className="animate-spin" /> : t("chat.emailCheckSuggestion.notNow")}
          </button>
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-caption text-danger">{error}</p>}
    </div>
  );
}
