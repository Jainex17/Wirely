import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { projectMembers, projects } from "@/lib/db/schema";

/** Owners can do anything. Editors work on the frames and cannot delete, share, or manage people. */
export type ProjectRole = "owner" | "editor";

export type AccessibleProject = typeof projects.$inferSelect & { role: ProjectRole };

/** The project when the user owns it. For what only an owner may do. */
export const getOwnedProject = async (projectId: string, userId: string) => {
  const [project] = await getDb()
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .limit(1);
  return project ?? null;
};

/**
 * The project when the user owns it or was let in as an editor, with which of
 * the two it is. Every read and edit goes through here. An owner costs one
 * query, since the editor polls it.
 */
export const getProjectForUser = async (projectId: string, userId: string): Promise<AccessibleProject | null> => {
  const owned = await getOwnedProject(projectId, userId);
  if (owned) return { ...owned, role: "owner" };
  try {
    const [project] = await getDb()
      .select(getTableColumns(projects))
      .from(projects)
      .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
      .where(
        and(
          eq(projects.id, projectId),
          eq(projectMembers.userId, userId),
          eq(projectMembers.role, "editor"),
          // Archived projects are the owner's to see.
          eq(projects.status, "active"),
        ),
      )
      .limit(1);
    return project ? { ...project, role: "editor" } : null;
  } catch (error) {
    if (isMissingRelationError(error)) return null;
    throw error;
  }
};

/** Ids of the projects shared with the user. None on a database without the members table. */
export const listSharedProjectIds = async (userId: string) => {
  try {
    const rows = await getDb()
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(and(eq(projectMembers.userId, userId), eq(projectMembers.role, "editor")));
    return rows.map((row) => row.projectId);
  } catch (error) {
    if (isMissingRelationError(error)) return [];
    throw error;
  }
};

export const roleColumn = (userId: string) =>
  sql<ProjectRole>`case when ${projects.userId} = ${userId} then 'owner' else 'editor' end`;
