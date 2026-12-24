/**
 * Runs `task` once the browser has nothing more urgent, for start-up work the
 * first paint does not need. Returns a cancel function. Safari has no
 * requestIdleCallback, so there it waits a moment instead.
 */
export const whenIdle = (task: () => void, timeout = 2_000) => {
  if (typeof window.requestIdleCallback !== "function") {
    const timer = window.setTimeout(task, 300);
    return () => window.clearTimeout(timer);
  }
  const id = window.requestIdleCallback(task, { timeout });
  return () => window.cancelIdleCallback(id);
};
