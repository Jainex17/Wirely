import { and, asc, count, eq, getTableColumns, sql, sum } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { getOwnedProject, getProjectForUser } from "@/lib/db/queries/access";
import { projectAssets, projects } from "@/lib/db/schema";
import {
  AssetRejectedError,
  checkAssetQuota,
  cleanAssetName,
  compressImage,
  MAX_STORED_BYTES,
} from "@/lib/projectAssets";

// Everything but the bytes, for lists.
const { data: _data, ...assetSummaryColumns } = getTableColumns(projectAssets);
void _data;

export type ProjectAssetSummary = Omit<typeof projectAssets.$inferSelect, "data">;

export const listProjectAssetsForUser = async (projectId: string, userId: string) => {
  if (!(await getProjectForUser(projectId, userId))) return [];
  return getDb()
    .select(assetSummaryColumns)
    .from(projectAssets)
    .where(eq(projectAssets.projectId, projectId))
    .orderBy(asc(projectAssets.createdAt));
};

/**
 * Compresses and stores an upload for a project the user can edit. It counts
 * against the owner's storage, whoever uploads it. Throws
 * AssetRejectedError with a message fit to show when the image cannot go in.
 */
export const saveProjectAsset = async ({
  projectId,
  userId,
  name,
  bytes,
}: {
  projectId: string;
  userId: string;
  name: string | null;
  bytes: Buffer;
}): Promise<ProjectAssetSummary | null> => {
  const project = await getProjectForUser(projectId, userId);
  if (!project) return null;
  const ownerId = project.userId;
  const image = await compressImage(bytes);
  if (image.data.byteLength > MAX_STORED_BYTES) {
    throw new AssetRejectedError(
      "The image is still over 1.5 MB after compression. Resize it to at most 2560 px and try again.",
    );
  }

  return getDb().transaction(async (tx) => {
    // Holds the owner's other uploads until this one commits, so two at once
    // cannot both pass the limits on the same totals.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`asset-upload:${ownerId}`}))`);

    const [{ projectImageCount }] = await tx
      .select({ projectImageCount: count() })
      .from(projectAssets)
      .where(eq(projectAssets.projectId, projectId));
    const [{ userStoredBytes }] = await tx
      .select({ userStoredBytes: sum(projectAssets.byteSize).mapWith(Number) })
      .from(projectAssets)
      .innerJoin(projects, eq(projects.id, projectAssets.projectId))
      .where(eq(projects.userId, ownerId));
    const rejection = checkAssetQuota({
      projectImageCount,
      userStoredBytes: userStoredBytes ?? 0,
      newBytes: image.data.byteLength,
    });
    if (rejection) throw new AssetRejectedError(rejection);

    const [asset] = await tx
      .insert(projectAssets)
      .values({
        projectId,
        name: cleanAssetName(name),
        mimeType: image.mimeType,
        byteSize: image.data.byteLength,
        width: image.width,
        height: image.height,
        data: image.data,
      })
      .returning(assetSummaryColumns);
    return asset ?? null;
  });
};

/** For the project's owner, since pages that use the image break and there is no undo. */
export const deleteProjectAssetForUser = async ({
  projectId,
  assetId,
  userId,
}: {
  projectId: string;
  assetId: string;
  userId: string;
}) => {
  if (!(await getOwnedProject(projectId, userId))) return false;
  const deleted = await getDb()
    .delete(projectAssets)
    .where(and(eq(projectAssets.id, assetId), eq(projectAssets.projectId, projectId)))
    .returning({ id: projectAssets.id });
  return deleted.length > 0;
};

/** The bytes behind /api/assets/<id>. The id is unguessable, which is the access check. */
export const getAssetData = async (assetId: string) => {
  const [asset] = await getDb()
    .select({ mimeType: projectAssets.mimeType, data: projectAssets.data })
    .from(projectAssets)
    .where(eq(projectAssets.id, assetId))
    .limit(1);
  return asset ?? null;
};
