import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import { detectComposerSecrets, redactComposerSecrets } from "@/lib/composer-secret";
import { t } from "@/lib/i18n";

export function useComposerSecretGuard(draftId: string, text: string) {
  const [warningOpen, setWarningOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    setWarningOpen(false);
    setAcknowledged(false);
  }, [draftId]);

  useEffect(() => {
    if (warningOpen && detectComposerSecrets(text).length === 0) setWarningOpen(false);
  }, [warningOpen, text]);

  const shouldBlockSend = (candidate: string) => {
    if (acknowledged || detectComposerSecrets(candidate).length === 0) return false;
    setWarningOpen(true);
    return true;
  };

  const redact = (current: string, onEdit: (next: string) => void) => {
    onEdit(redactComposerSecrets(current));
    setWarningOpen(false);
  };

  const allowOnce = () => {
    setAcknowledged(true);
    setWarningOpen(false);
  };

  const reset = () => {
    setWarningOpen(false);
    setAcknowledged(false);
  };

  return { warningOpen, shouldBlockSend, redact, allowOnce, reset };
}

export function ComposerSecretWarning({
  onRemove,
  onSendAnyway,
}: {
  onRemove: () => void;
  onSendAnyway: () => void;
}) {
  return (
    <div
      role="alert"
      data-composer-secret-warning
      className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-warning/35 bg-warning/10 px-3 py-2 text-small text-ink"
    >
      <ShieldAlert size={16} aria-hidden="true" className="shrink-0 text-warning" />
      <span className="min-w-0 flex-1">{t("composer.secretWarning.body")}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onRemove}
          className="ui-button ui-button-sm border-warning/40 bg-card text-ink hover:bg-raised"
        >
          {t("composer.secretWarning.remove")}
        </button>
        <button
          type="button"
          onClick={onSendAnyway}
          className="ui-button ui-button-sm border-transparent bg-transparent text-ink-secondary hover:bg-raised hover:text-ink"
        >
          {t("composer.secretWarning.sendAnyway")}
        </button>
      </div>
    </div>
  );
}
