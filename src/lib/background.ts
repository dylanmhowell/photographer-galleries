/**
 * Schedule non-blocking background work (analytics writes, outbound CRM activity
 * webhooks, visitor download counters) on Cloudflare Workers via `waitUntil`,
 * with a safe fire-and-forget fallback for Node / local dev / unit tests.
 */

type WaitUntilFn = (promise: Promise<unknown>) => void;

let waitUntilLoader: Promise<WaitUntilFn | null> | null = null;

function getWaitUntil(): Promise<WaitUntilFn | null> {
  if (!waitUntilLoader) {
    waitUntilLoader = import(/* @vite-ignore */ "cloudflare:workers")
      .then((mod) => {
        const fn = (mod as { waitUntil?: unknown }).waitUntil;
        return typeof fn === "function" ? (fn as WaitUntilFn) : null;
      })
      .catch(() => null);
  }
  return waitUntilLoader;
}

export function runInBackground(
  task: () => Promise<unknown>,
  label = "background task",
): void {
  const promise = Promise.resolve()
    .then(task)
    .catch((err) => {
      console.error(`[bg] ${label} failed:`, err);
    });

  void getWaitUntil().then((waitUntil) => {
    if (!waitUntil) return;
    try {
      waitUntil(promise);
    } catch {
      // Called outside an active Workers request context (e.g. unit tests);
      // the promise still runs to completion in the current runtime.
    }
  });
}
