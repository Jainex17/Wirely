import { describe, expect, it } from "bun:test";

import { etagForVersion, isEtagCurrent } from "./etag";

const etag = etagForVersion(new Date("2026-12-24T10:00:00.123Z"));

describe("isEtagCurrent", () => {
  it("matches the version the browser holds, weak or in a list", () => {
    expect(isEtagCurrent(etag, etag)).toBe(true);
    expect(isEtagCurrent(`W/${etag}`, etag)).toBe(true);
    expect(isEtagCurrent(`"1", W/${etag}`, etag)).toBe(true);
  });

  it("does not match another version or a first request", () => {
    expect(isEtagCurrent(null, etag)).toBe(false);
    expect(isEtagCurrent("", etag)).toBe(false);
    expect(isEtagCurrent(etagForVersion(new Date("2026-12-24T10:00:00.124Z")), etag)).toBe(false);
  });
});
