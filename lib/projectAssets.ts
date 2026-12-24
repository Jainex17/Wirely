/**
 * Project images: compression before storage, the signed upload link an MCP
 * agent sends a local file to with curl, and inlining for renders that have no
 * origin to load /api/assets/<id> from. Server only.
 *
 * An agent uploads through a link instead of a tool argument so the image
 * bytes never pass through its context as base64.
 */
import type { Metadata } from "sharp";

import { ASSET_PATHS_IN_HTML } from "@/lib/assetPaths";
import { createProjectGrant, verifyProjectGrant } from "@/lib/security/projectGrant";
import { readCurrentMasterSecret } from "@/lib/security/userApiKeyCrypto";

/** Vercel rejects request bodies over 4.5 MB, so uploads stop short of it. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** What one image may take in the database after compression. */
export const MAX_STORED_BYTES = 1.5 * 1024 * 1024;
export const MAX_ASSETS_PER_PROJECT = 30;
/**
 * Everything one user's images may take across all their projects. Images
 * share the app's one small Postgres database, so without this one account
 * could fill it for everyone.
 */
export const MAX_STORED_BYTES_PER_USER = 25 * 1024 * 1024;
/** Longest side kept. Larger photos are scaled down, which a design never shows anyway. */
const MAX_DIMENSION = 2560;
const UPLOAD_TTL_MS = 15 * 60 * 1000;
const ASSET_NAME_MAX_CHARS = 120;

export class AssetRejectedError extends Error {}

const FORMAT_MIME: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

/**
 * Makes an upload as small as it can be without visible loss. Graphics with
 * flat color (PNG, GIF) go to lossless WebP, which keeps every pixel. Photos
 * go to WebP at quality 90. The original is kept whenever it is already
 * smaller. Animated images are kept as they are.
 */
export const compressImage = async (input: Buffer) => {
  // Loaded here, so routes that only serve or list images start without it.
  const { default: sharp } = await import("sharp");
  let metadata: Metadata;
  try {
    metadata = await sharp(input).metadata();
  } catch {
    throw new AssetRejectedError("The file is not an image Wirely can read.");
  }
  const mimeType = metadata.format ? FORMAT_MIME[metadata.format] : undefined;
  if (!mimeType || !metadata.width || !metadata.height) {
    throw new AssetRejectedError("Upload a PNG, JPEG, WebP, GIF, or AVIF image.");
  }

  const original = { data: input, mimeType, width: metadata.width, height: metadata.height };
  if ((metadata.pages ?? 1) > 1) return original;

  const lossless = metadata.format === "png" || metadata.format === "gif";
  const { data, info } = await sharp(input)
    .rotate()
    .resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp(lossless ? { lossless: true, effort: 6 } : { quality: 90, effort: 6 })
    .toBuffer({ resolveWithObject: true });

  const resized = info.width !== metadata.width || info.height !== metadata.height;
  return data.byteLength < input.byteLength || resized
    ? { data, mimeType: "image/webp", width: info.width, height: info.height }
    : original;
};

/** Why one more image of `newBytes` cannot be stored, or null when it fits both limits. */
export const checkAssetQuota = ({
  projectImageCount,
  userStoredBytes,
  newBytes,
}: {
  projectImageCount: number;
  userStoredBytes: number;
  newBytes: number;
}) => {
  if (projectImageCount >= MAX_ASSETS_PER_PROJECT) {
    return `A project holds up to ${MAX_ASSETS_PER_PROJECT} images. Delete one to add another.`;
  }
  if (userStoredBytes + newBytes > MAX_STORED_BYTES_PER_USER) {
    const usedMb = (userStoredBytes / 1024 / 1024).toFixed(1);
    return (
      `Your images across all projects can take up to ${MAX_STORED_BYTES_PER_USER / 1024 / 1024} MB, ` +
      `and ${usedMb} MB is used. Delete some images to add this one.`
    );
  }
  return null;
};

/** A readable file name, since agents and the sidebar both show it. */
export const cleanAssetName = (name: string | null | undefined) => {
  const cleaned = (name ?? "")
    .replace(/[\u0000-\u001f<>"'`\\/]/g, "")
    .trim()
    .slice(0, ASSET_NAME_MAX_CHARS);
  return cleaned || "image";
};

const UPLOAD_PURPOSE = "wirely-asset-upload-key";

/** A short lived link that stores one PUT body as an image in the project. */
export const createAssetUploadPath = (
  grant: { projectId: string; userId: string },
  now = Date.now(),
  masterSecret = readCurrentMasterSecret(),
) => `/api/assets/upload?${createProjectGrant(UPLOAD_PURPOSE, grant, UPLOAD_TTL_MS, now, masterSecret)}`;

/** The project and user a link was signed for, or null when it is forged or expired. */
export const verifyAssetUpload = (
  params: URLSearchParams,
  now = Date.now(),
  masterSecret = readCurrentMasterSecret(),
) => verifyProjectGrant(UPLOAD_PURPOSE, params, now, masterSecret);

/**
 * Swaps each /api/assets/<id> in a document for a data URL. The headless
 * screenshot loads HTML with no origin, so a relative path would not resolve.
 */
export const inlineAssets = async (
  html: string,
  loadAsset: (assetId: string) => Promise<{ mimeType: string; data: Buffer } | null>,
) => {
  const ids = [
    ...new Set([...html.matchAll(ASSET_PATHS_IN_HTML)].map((match) => match[1].toLowerCase())),
  ];
  if (ids.length === 0) return html;
  const dataUrls = new Map<string, string>();
  for (const id of ids) {
    const asset = await loadAsset(id);
    if (asset) dataUrls.set(id, `data:${asset.mimeType};base64,${asset.data.toString("base64")}`);
  }
  return html.replace(
    ASSET_PATHS_IN_HTML,
    (path, id: string) => dataUrls.get(id.toLowerCase()) ?? path,
  );
};

/**
 * Reads an upload body as bytes, stopping at `maxBytes` without
 * buffering the rest. Null when the body is empty or too large.
 */
export const readUploadBody = async (request: Request, maxBytes = MAX_UPLOAD_BYTES) => {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(chunk.value);
  }
  return size > 0 ? Buffer.concat(chunks) : null;
};

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
