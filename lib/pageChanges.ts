// The host refuses a response over 4.5 MB. The rest is room for the other fields.
const MAX_RESPONSE_HTML_BYTES = 4_000_000;

const jsonBytes = (html: string) => new TextEncoder().encode(JSON.stringify(html)).length;

/**
 * The changed pages one poll can carry. A component or token change rewrites
 * every page at once, which on a large project is more than one response holds.
 * The oldest changes go first, and `resumeFrom` is when the last one sent
 * changed, or null when all of them fit. Pages changed at that same moment go
 * along even past the limit, so the next poll always starts on new ones. The
 * order of `changed` is kept.
 */
export const takeChangeBatch = <Change extends { htmlContent: string; updatedAt: Date }>(
  changed: Change[],
  maxBytes = MAX_RESPONSE_HTML_BYTES,
) => {
  const oldestFirst = [...changed].sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
  let bytes = 0;
  let last: Change | undefined;
  const sent = new Set<Change>();
  for (const page of oldestFirst) {
    bytes += jsonBytes(page.htmlContent);
    if (last && bytes > maxBytes && page.updatedAt.getTime() !== last.updatedAt.getTime()) break;
    sent.add(page);
    last = page;
  }
  return {
    batch: changed.filter((page) => sent.has(page)),
    resumeFrom: last && sent.size < changed.length ? last.updatedAt : null,
  };
};
