import { useEffect } from "react";
import { computeKeyboardInset, shouldUndoPageSlide } from "@/lib/keyboard-inset";

const TOUCH_MEDIA = "(pointer: coarse)";

export function useKeyboardInset(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia?.(TOUCH_MEDIA).matches) return;
    const root = document.documentElement;
    let last = -1;

    const apply = () => {
      const innerHeight = window.innerHeight;
      if (shouldUndoPageSlide({
        innerHeight,
        viewportHeight: vv.height,
        offsetTop: vv.offsetTop,
        scrollY: window.scrollY,
        scale: vv.scale,
      })) {
        window.scrollTo(0, 0);
      }
      const inset = computeKeyboardInset({
        innerHeight,
        viewportHeight: vv.height,
        offsetTop: vv.offsetTop,
        scale: vv.scale,
      });
      if (inset !== last) {
        last = inset;
        root.style.setProperty("--keyboard-inset", `${inset}px`);
      }
    };

    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    window.addEventListener("orientationchange", apply);
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      window.removeEventListener("orientationchange", apply);
      root.style.removeProperty("--keyboard-inset");
    };
  }, []);
}
