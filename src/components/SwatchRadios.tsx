import { cn } from "@/lib/cn";
import { PLACE_SWATCH_LABEL, PLACE_SWATCH_ORDER, swatchFill, type PlaceSwatch } from "@/lib/place-look";
import { t } from "@/lib/i18n";

const RING_OFFSET = { panel: "ring-offset-panel", card: "ring-offset-card", menu: "ring-offset-menu" } as const;

export function SwatchRadios({ value, onChange, label, disabled = false, offset = "panel", none = false }: {
  value: PlaceSwatch | null; onChange: (swatch: PlaceSwatch) => void; label: string; disabled?: boolean; offset?: keyof typeof RING_OFFSET; none?: boolean;
}) {
  const plain = (option: PlaceSwatch) => none && option === "slate";
  // With None offered it comes first, and it is the choice while there is no colour.
  const order = none ? (["slate", ...PLACE_SWATCH_ORDER.filter((option) => option !== "slate")] as PlaceSwatch[]) : PLACE_SWATCH_ORDER;
  const chosen = (option: PlaceSwatch) => option === value || (none && value === null && option === "slate");
  const focusable = value ?? order[0];
  return <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className="flex flex-wrap gap-2.5 in-data-[settings-look=simple]:gap-2">
    {order.map((option) => <button key={option} type="button" role="radio" aria-checked={chosen(option)}
      aria-label={t(plain(option) ? "placeLook.none" : PLACE_SWATCH_LABEL[option])} title={t(plain(option) ? "placeLook.none" : PLACE_SWATCH_LABEL[option])}
      data-swatch={option} disabled={disabled} onClick={() => onChange(option)}
      onKeyDown={(event) => {
        const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
        if (!delta) return;
        event.preventDefault();
        const next = order[(order.indexOf(option) + delta + order.length) % order.length]!;
        onChange(next);
        (event.currentTarget.parentElement?.querySelector(`[data-swatch="${next}"]`) as HTMLElement | null)?.focus();
      }}
      tabIndex={option === focusable ? 0 : -1}
      className={cn("grid size-8 place-items-center rounded-full border transition-[box-shadow] in-data-[settings-look=simple]:size-5 in-data-[settings-look=simple]:border-[0.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-default",
        plain(option) ? "border-ink/55 text-ink/55 in-data-[settings-look=simple]:border-hairline in-data-[settings-look=simple]:text-ink-tertiary" : "border-ink/10",
        chosen(option) && cn("ring-2 ring-ink/70 ring-offset-2 in-data-[settings-look=simple]:ring-ink", RING_OFFSET[offset]), disabled && !chosen(option) && "opacity-50")}
      style={plain(option) ? undefined : { background: swatchFill(option) }}>
      {plain(option) && <span aria-hidden="true" className="h-[1.5px] w-[60%] -rotate-45 rounded-full bg-current" />}
    </button>)}
  </div>;
}
