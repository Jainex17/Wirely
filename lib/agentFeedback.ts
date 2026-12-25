/**
 * Comments the user sends from the canvas to the agent they already have
 * running. An MCP server without an open channel cannot call the agent, so the
 * agent calls `wait_for_feedback`, which holds the request until the user sends
 * something or time runs out, and then calls it again.
 *
 * Rules only, so the timing is tested without a database.
 */

export const WAIT_TOOL_NAME = "wait_for_feedback";

// Codex drops a tool call after 60 seconds and Claude Code gives a remote
// server 60 to start answering, the same as the route's own limit. This leaves
// room for a cold start.
export const WAIT_HOLD_MS = 40_000;
export const WAIT_CHECK_MS = 2_000;

/**
 * Quiet waits in a row before the agent is told to stop, about 13 minutes. A
 * held request takes server time and keeps the database awake, so an agent left
 * waiting for days would use up the free hosting for everyone.
 */
export const MAX_QUIET_WAITS = 20;

/** How long after a wait the agent still counts as listening, while it reads the answer and calls again. */
const BETWEEN_WAITS_MS = 30_000;
/** A gap this long means the last run of waits ended and this is a new one. */
const NEW_RUN_AFTER_MS = 3 * 60_000;
/** An agent that calls again this soon after being told to stop did not listen. A user asking again takes longer. */
const IGNORED_STOP_MS = 8_000;

export interface WaitState {
  quietWaits: number;
  updatedAt: Date;
}

/** What a wait starting now does: hold, with the quiet waits before it, or refuse. */
export const beginWait = (
  previous: WaitState | null,
  now: Date,
): { refused: true } | { refused: false; quietWaits: number } => {
  if (!previous) return { refused: false, quietWaits: 0 };
  const age = now.getTime() - previous.updatedAt.getTime();
  const wasTold = previous.quietWaits >= MAX_QUIET_WAITS;
  if (wasTold && age < IGNORED_STOP_MS) return { refused: true };
  return { refused: false, quietWaits: wasTold || age > NEW_RUN_AFTER_MS ? 0 : previous.quietWaits };
};

/** When an agent that waits until `waitEnds` stops counting as listening. */
export const listeningUntil = (waitEnds: Date) => new Date(waitEnds.getTime() + BETWEEN_WAITS_MS);

/**
 * Runs `check` until it returns something, `holdMs` passes, or the caller hangs
 * up. Nothing is checked after a hang up, since what a check takes is marked as
 * handed over.
 */
export const holdForResult = async <Result>(
  check: () => Promise<Result | null>,
  { holdMs, everyMs, signal }: { holdMs: number; everyMs: number; signal?: AbortSignal },
): Promise<Result | null> => {
  const ends = Date.now() + holdMs;
  while (!signal?.aborted) {
    const result = await check();
    if (result !== null) return result;
    const left = ends - Date.now();
    if (left <= 0) return null;
    await new Promise((resolve) => setTimeout(resolve, Math.min(everyMs, left)));
  }
  return null;
};

// A cancel can overtake the call it names, on another server or a cold start.
const CANCEL_RETRY_MS = [400, 1_000, 2_000, 3_000];

/** Tries `cancel` again until it finds the call, for a few seconds. Most cancels are of other tools and never do. */
export const retryCancel = async (cancel: () => Promise<boolean>, delays = CANCEL_RETRY_MS) => {
  for (const delay of delays) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (await cancel()) return true;
  }
  return false;
};

/** What the user pastes into their agent so it starts to listen. */
export const buildListenPrompt = (editorUrl: string) =>
  `Wait for my feedback on ${editorUrl} in Wirely. Call ${WAIT_TOOL_NAME}, make each change I send, ` +
  "resolve it, and call it again until it tells you to stop.";
