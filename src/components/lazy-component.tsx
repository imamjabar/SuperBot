import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { registerLazyComponent } from "@/lib/lazy-registry";
import { tryReloadForStaleChunk } from "@/lib/stale-chunk";

export type LazyComponent<P> = ((props: P) => ReactNode) & {
  preload: () => Promise<ComponentType<P>>;
  resolved: () => ComponentType<P> | undefined;
};

export function lazyComponent<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  fallback?: (props: Props) => ReactNode,
): LazyComponent<Props> {
  let ready: ComponentType<Props> | undefined;
  let loading: Promise<ComponentType<Props>> | undefined;
  const preload = () =>
    (loading ??= load().then(
      (component) => (ready = component),
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    ));
  registerLazyComponent(preload);
  function Lazy(props: Props) {
    const [Loaded, setLoaded] = useState(() => ready);
    useEffect(() => {
      if (Loaded) return;
      let live = true;
      void preload().then(
        (component) => {
          if (live) setLoaded(() => component);
        },
        (error: unknown) => {
          if (live) tryReloadForStaleChunk(error);
        },
      );
      return () => {
        live = false;
      };
    }, [Loaded]);
    if (Loaded) return <Loaded {...props} />;
    return fallback ? fallback(props) : null;
  }
  return Object.assign(Lazy, { preload, resolved: () => ready });
}
