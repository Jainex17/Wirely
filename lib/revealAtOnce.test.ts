import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { REVEAL_AT_ONCE_SCRIPT } from "./revealAtOnce";

const reactServer = readFileSync(
  "node_modules/next/dist/compiled/react-dom/cjs/react-dom-server.node.production.js",
  "utf8",
);

describe("REVEAL_AT_ONCE_SCRIPT", () => {
  it("still matches how React decides to wait", () => {
    expect(reactServer).toContain("requestAnimationFrame(function(){$RT=performance.now()});");
    expect(reactServer).toContain('"number"!==typeof $RT?requestAnimationFrame($RV.bind(null,$RB))');
  });

  it("keeps the paint time from being recorded, without throwing", () => {
    const window: Record<string, unknown> = {};
    window.window = window;
    expect(runInNewContext(`${REVEAL_AT_ONCE_SCRIPT};$RT=123;typeof $RT`, window)).toBe("undefined");
  });
});
