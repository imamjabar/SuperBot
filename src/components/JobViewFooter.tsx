import { t } from "@/lib/i18n";

export function JobViewFooter({ onBackToMain, pending = false }: { onBackToMain: () => void; pending?: boolean }) {
  return (
    <div
      data-testid="job-view-footer"
      className="pointer-events-auto mx-5 mb-4 flex items-center justify-between gap-3 rounded-2xl border border-hairline/60 bg-raised px-4 py-3"
    >
      <p className="text-small text-ink-secondary">{t("chat.jobView.readOnly")}</p>
      <button
        type="button"
        disabled={pending}
        aria-busy={pending || undefined}
        onClick={onBackToMain}
        className="shrink-0 rounded-full bg-accent px-3 py-1 text-small font-medium text-white transition-transform hover:bg-accent/90 active:scale-[0.97] disabled:opacity-60"
      >
        {t("chat.backToMainThread")}
      </button>
    </div>
  );
}
