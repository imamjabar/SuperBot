const loaders = new Set<() => Promise<unknown>>();

export function registerLazyComponent(preload: () => Promise<unknown>): void {
  loaders.add(preload);
}

/** Preload every lazyComponent registered by top-level imports so synchronous tests see rendered output. */
export async function preloadRegisteredLazyComponents(): Promise<void> {
  await Promise.allSettled([...loaders].map((load) => load()));
}
