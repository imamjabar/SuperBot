import { lazyComponent } from "./lazy-component";

const LazyCommandPalette = lazyComponent(async () => (await import("./CommandPalette")).CommandPalette);

export function preloadCommandPalette() {
  void LazyCommandPalette.preload().catch(() => {});
}

export function CommandPaletteHost({ onOpenChange }: { onOpenChange?: (open: boolean) => void }) {
  return <LazyCommandPalette onOpenChange={onOpenChange} />;
}
