import { describe, expect, it } from "bun:test";
import { beginWait, holdForResult, MAX_QUIET_WAITS, retryCancel } from "@/lib/agentFeedback";

const now = new Date("2026-12-25T10:00:00Z");
const ago = (seconds: number, quietWaits: number) => ({
  quietWaits,
  updatedAt: new Date(now.getTime() - seconds * 1000),
});

describe("beginWait", () => {
  it("counts quiet waits in a row and starts over after a break", () => {
    expect(beginWait(null, now)).toEqual({ refused: false, quietWaits: 0 });
    expect(beginWait(ago(5, 7), now)).toEqual({ refused: false, quietWaits: 7 });
    expect(beginWait(ago(600, 7), now)).toEqual({ refused: false, quietWaits: 0 });
  });

  it("refuses an agent that ignores the stop, and lets the user start it again", () => {
    expect(beginWait(ago(3, MAX_QUIET_WAITS), now)).toEqual({ refused: true });
    expect(beginWait(ago(12, MAX_QUIET_WAITS), now)).toEqual({ refused: false, quietWaits: 0 });
  });
});

describe("holdForResult", () => {
  const timing = { holdMs: 60, everyMs: 5 };

  it("returns as soon as there is something, and null when time runs out", async () => {
    let checks = 0;
    const started = Date.now();
    expect(await holdForResult(async () => (++checks === 3 ? "sent" : null), timing)).toBe("sent");
    expect(Date.now() - started).toBeLessThan(50);
    expect(await holdForResult(async () => null, timing)).toBeNull();
  });

  it("takes nothing once the caller has hung up", async () => {
    const caller = new AbortController();
    let taken = 0;
    const held = holdForResult(
      async () => {
        taken += 1;
        caller.abort();
        return null;
      },
      { ...timing, signal: caller.signal },
    );
    expect(await held).toBeNull();
    expect(taken).toBe(1);
  });
});

it("keeps looking for a call its cancel overtook, and gives up on one that is not there", async () => {
  let tries = 0;
  expect(await retryCancel(async () => ++tries === 2, [1, 1, 1])).toBe(true);
  expect(tries).toBe(2);
  expect(await retryCancel(async () => false, [1, 1])).toBe(false);
});
