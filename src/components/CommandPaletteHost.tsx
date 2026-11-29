import { useEffect, useState } from "react";
import { OPEN_COMMAND_PALETTE_EVENT } from "./command-palette-event";
import { lazyComponent } from "./lazy-component";

const LazyCommandPalette = lazyComponent(async () => (await import("./CommandPalette")).CommandPaletteDialog);

export function preloadCommandPalette() {
  void LazyCommandPalette.preload().catch(() => {});
}

export function CommandPaletteHost({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        setOpen((current) => !current);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onOpen);
    };
  }, []);

  useEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  if (!open) return null;
  return <LazyCommandPalette open={open} onClose={() => setOpen(false)} />;
}
