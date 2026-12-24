/** Names one version of a response, from the time its data was last written. */
export const etagForVersion = (updatedAt: Date) => `"${updatedAt.getTime()}"`;

/**
 * True when the browser already holds this version. A proxy that compresses a
 * response may mark its tag weak with a "W/" prefix, which still matches.
 */
export const isEtagCurrent = (ifNoneMatch: string | null, etag: string) =>
  (ifNoneMatch ?? "").split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
