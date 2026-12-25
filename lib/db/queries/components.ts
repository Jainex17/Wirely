import { and, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import {
  type ComponentSource,
  extendHistory,
  MAX_COMPONENTS_PER_PROJECT,
  type ProjectComponent,
  readComponentReferences,
} from "@/lib/components";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { projectComponents } from "@/lib/db/schema";

const listedColumns = {
  id: projectComponents.id,
  name: projectComponents.name,
  html: projectComponents.html,
  version: projectComponents.version,
  codePath: projectComponents.codePath,
};

const hasName = (name: string) => sql`lower(${projectComponents.name}) = lower(${name})`;

/** The project's components by name. Throws on a database without the table. Callers check ownership. */
export const listProjectComponents = async (projectId: string): Promise<ProjectComponent[]> =>
  getDb()
    .select(listedColumns)
    .from(projectComponents)
    .where(eq(projectComponents.projectId, projectId))
    .orderBy(asc(projectComponents.name));

/**
 * Changes whenever a component is added, changed, or deleted, so an open editor
 * knows to load the list again. Empty on a database without the table.
 */
export const getComponentsStamp = async (projectId: string) => {
  try {
    const [row] = await getDb()
      .select({ stamp: sql<string>`count(*) || ' ' || coalesce(max(${projectComponents.updatedAt})::text, '')` })
      .from(projectComponents)
      .where(eq(projectComponents.projectId, projectId));
    return row?.stamp ?? "";
  } catch (error) {
    if (isMissingRelationError(error)) return "";
    throw error;
  }
};

/** The components a page's HTML uses, with their past versions. No query for a page that uses none. */
export const getReferencedComponents = async (projectId: string, html: string): Promise<ComponentSource[]> => {
  const { ids, names } = readComponentReferences(html);
  if (ids.length === 0 && names.length === 0) return [];
  try {
    return await getDb()
      .select({
        id: projectComponents.id,
        name: projectComponents.name,
        version: projectComponents.version,
        html: projectComponents.html,
        history: projectComponents.history,
      })
      .from(projectComponents)
      .where(
        and(
          eq(projectComponents.projectId, projectId),
          or(ids.length > 0 ? inArray(projectComponents.id, ids) : undefined, ...names.map(hasName)),
        ),
      );
  } catch (error) {
    // Before the migration runs, no project has components.
    if (isMissingRelationError(error)) return [];
    throw error;
  }
};

/** One component by id or by name, or null. Callers check ownership. */
export const getProjectComponent = async (projectId: string, by: { id: string } | { name: string }) => {
  const [row] = await getDb()
    .select()
    .from(projectComponents)
    .where(
      and(eq(projectComponents.projectId, projectId), "id" in by ? eq(projectComponents.id, by.id) : hasName(by.name)),
    )
    .limit(1);
  return row ?? null;
};

// The editor loads every component in one response, and the host refuses one over 4.5 MB.
const MAX_PROJECT_COMPONENTS_BYTES = 4_000_000;

/** Whether the project's components still fit one response with `html` in place of component `id`. */
const hasRoomFor = async (projectId: string, html: string, id?: string) => {
  const [row] = await getDb()
    .select({ bytes: sql<string>`coalesce(sum(octet_length(to_json(${projectComponents.html})::text)), 0)` })
    .from(projectComponents)
    .where(and(eq(projectComponents.projectId, projectId), id ? ne(projectComponents.id, id) : undefined));
  return Number(row?.bytes ?? 0) + Buffer.byteLength(JSON.stringify(html)) <= MAX_PROJECT_COMPONENTS_BYTES;
};

export type ComponentRow = NonNullable<Awaited<ReturnType<typeof getProjectComponent>>>;

/** Adds a component. Null when the name is taken, "full" when the project has too many or they are too large together. */
export const insertProjectComponent = async (values: {
  projectId: string;
  name: string;
  html: string;
  codePath?: string | null;
}) => {
  const db = getDb();
  const count = await db.$count(projectComponents, eq(projectComponents.projectId, values.projectId));
  if (count >= MAX_COMPONENTS_PER_PROJECT || !(await hasRoomFor(values.projectId, values.html))) return "full" as const;
  const [row] = await db.insert(projectComponents).values(values).onConflictDoNothing().returning();
  return row ?? null;
};

/**
 * Writes a change to the component `current` was read from. HTML that differs
 * makes a new version. Null when another save got there first, "full" when it
 * would make the project's components too large together.
 */
export const updateProjectComponent = async (
  current: ComponentRow,
  { html, codePath }: { html: string; codePath?: string | null },
) => {
  const isNewVersion = html !== current.html;
  // Making one smaller is always allowed, since that is the way out.
  if (html.length > current.html.length && !(await hasRoomFor(current.projectId, html, current.id))) return "full" as const;
  const [row] = await getDb()
    .update(projectComponents)
    .set({
      ...(codePath !== undefined ? { codePath } : {}),
      ...(isNewVersion
        ? {
            html,
            version: current.version + 1,
            history: extendHistory(current.history, { version: current.version, html: current.html }),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(projectComponents.id, current.id), eq(projectComponents.version, current.version)))
    .returning();
  return row ?? null;
};

/** Deletes a component. Its copies in pages stay as plain markup. Callers check ownership. */
export const deleteProjectComponent = async (projectId: string, id: string) => {
  const [row] = await getDb()
    .delete(projectComponents)
    .where(and(eq(projectComponents.projectId, projectId), eq(projectComponents.id, id)))
    .returning({ name: projectComponents.name });
  return row ?? null;
};
