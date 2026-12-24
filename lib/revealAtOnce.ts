/**
 * React streams a page as its loading screen first and the content after. Its
 * inline script then holds finished content back until the loading screen has
 * been up for 300 ms, which a fast server turns into 300 ms of waiting for a
 * page already in the browser. The script swaps on the next frame instead when
 * `$RT`, the time the loading screen painted, is not a number, so this keeps
 * it from ever becoming one.
 *
 * `$RT` is React's own, with no public setting for it. If an upgrade renames
 * it, the 300 ms come back and nothing breaks; lib/revealAtOnce.test.ts fails
 * to say so.
 */
export const REVEAL_AT_ONCE_SCRIPT = `Object.defineProperty(window,"$RT",{get:function(){},set:function(){}})`;
