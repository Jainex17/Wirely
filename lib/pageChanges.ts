// The host refuses a response over 4.5 MB. HTML grows in JSON and in UTF-8.
export const MAX_RESPONSE_HTML_CHARS = 3_000_000;

/**
 * The changed pages one poll can carry. A component or token change rewrites
 * every page at once, which on a large project is more than one response holds.
 * The oldest changes go first, and `resumeFrom` is when the last one sent
 * changed, or null when all of them fit. The order of `changed` is kept.
 */
export const takeChangeBatch = <Change extends { htmlContent: string; updatedAt: Date }>(
  changed: Change[],
  maxChars = MAX_RESPONSE_HTML_CHARS,
) => {
  let chars = 0;
  const oldestFirst = [...changed].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
  const taken = oldestFirst.filter((page, index) => {
    chars += page.htmlContent.length;
    return index === 0 || chars <= maxChars;
  });
  if (taken.length === changed.length) return { batch: changed, resumeFrom: null };
  const sent = new Set(taken);
  return { batch: changed.filter((page) => sent.has(page)), resumeFrom: taken[taken.length - 1].updatedAt };
};
