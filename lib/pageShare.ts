/**
 * Signed, expiring links to one page's HTML, for the "Copy for agent" prompt.
 * A coding agent fetches the link without a Wirely session, so the signature
 * names the page and the person who made the link. The route then checks that
 * they can still open the project, so a link dies with its maker's access.
 * Links also expire, and deleting the page or rotating the master secret kills them.
 */
import { createHmac, timingSafeEqual } from "crypto";

import { readCurrentMasterSecret } from "@/lib/security/userApiKeyCrypto";

export const PAGE_SHARE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Its own key, so a share signature can never double as anything the master
// secret protects.
const shareKey = (masterSecret: Buffer) =>
  createHmac("sha256", masterSecret).update("wirely-page-share-key").digest();

const sign = (claims: string, masterSecret: Buffer) =>
  createHmac("sha256", shareKey(masterSecret)).update(claims).digest("base64url");

// A link without `by` is from before projects had more than one person, so its
// owner made it. None are made any more; drop this a week after the deploy.
const claimsOf = (pageId: string, by: string | null, expiresAt: number) =>
  by === null ? `v1:${pageId}:${expiresAt}` : `v2:${pageId}:${by}:${expiresAt}`;

export const createPageSharePath = (
  pageId: string,
  userId: string,
  now = Date.now(),
  masterSecret = readCurrentMasterSecret(),
) => {
  const expiresAt = now + PAGE_SHARE_TTL_MS;
  const signature = sign(claimsOf(pageId, userId, expiresAt), masterSecret);
  return {
    path: `/api/share/pages/${encodeURIComponent(pageId)}?by=${encodeURIComponent(userId)}&exp=${expiresAt}&sig=${signature}`,
    expiresAt,
  };
};

export const verifyPageShare = (
  { pageId, by, exp, sig }: { pageId: string; by: string | null; exp: string | null; sig: string | null },
  now = Date.now(),
  masterSecret = readCurrentMasterSecret(),
) => {
  const expiresAt = Number(exp);
  if (!sig || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const expected = Buffer.from(sign(claimsOf(pageId, by, expiresAt), masterSecret));
  const actual = Buffer.from(sig);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};
