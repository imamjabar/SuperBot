// The app loads lazy UI components on first use; synchronous component tests (renderToStaticMarkup, flushSync) expect
// them to be ready before assertions run, just like all-locales.ts does for language packs.
import { beforeAll } from "vitest";
import { preloadRegisteredLazyComponents } from "../lib/lazy-registry.ts";

beforeAll(async () => {
  await preloadRegisteredLazyComponents();
});
