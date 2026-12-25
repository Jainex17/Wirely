import { and, desc, eq, gt, inArray, isNotNull, or } from "drizzle-orm";
import type { ArrangementRows, CanvasArrangement } from "@/lib/canvasArrangement";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { listSharedProjectIds } from "@/lib/db/queries/access";
import { lockProjectTabs } from "@/lib/db/queries/tabs";
import {
  projectAgentState,
  projectMemory,
  projectPageAgentBaselines,
  projects,
  projectSelections,
} from "@/lib/db/schema";
import type { DesignTokens } from "@/lib/designTokens";
import { logger } from "@/lib/logger";
import { type MemoryParseResult, mergeMemoryUpdate, type ProjectMemory } from "@/lib/projectMemory";

/** The project's tokens, or null when it has none. Callers check ownership. */
export const getDesignTokens = async (projectId: string): Promise<DesignTokens | null> => {
  try {
    const [row] = await getDb()
      .select({ designTokens: projectAgentState.designTokens })
      .from(projectAgentState)
      .where(eq(projectAgentState.projectId, projectId))
      .limit(1);
    return row?.designTokens ?? null;
  } catch (error) {
    // Before the migration runs, no project has tokens.
    if (isMissingRelationError(error)) return null;
    throw error;
  }
};

/** Stores the tokens. `setDesignTokens` in `lib/projectPages.ts` also writes them into the pages. Callers check ownership. */
export const storeDesignTokens = async (projectId: string, tokens: DesignTokens) => {
  const designTokens = Object.keys(tokens).length > 0 ? tokens : null;
  await getDb()
    .insert(projectAgentState)
    .values({ projectId, designTokens })
    .onConflictDoUpdate({ target: projectAgentState.projectId, set: { designTokens } });
};

/** The project's context and rules, empty when it has none. Callers check ownership. */
export const getProjectMemory = async (projectId: string): Promise<ProjectMemory> => {
  try {
    const [row] = await getDb()
      .select({ context: projectMemory.context, rules: projectMemory.rules })
      .from(projectMemory)
      .where(eq(projectMemory.projectId, projectId))
      .limit(1);
    return row ?? { context: "", rules: [] };
  } catch (error) {
    // Before the migration runs, no project has memory.
    if (isMissingRelationError(error)) return { context: "", rules: [] };
    throw error;
  }
};

/** Attempts before a memory write gives up because others keep changing it. */
const MEMORY_WRITE_ATTEMPTS = 4;

/**
 * Applies a partial update (context, rules, or addRules) to the project's
 * memory. Each write only lands if the row still has the version it read, and
 * retries on a clash, so two saves at once both keep their changes. Callers
 * check ownership.
 */
export const updateProjectMemory = async (projectId: string, update: unknown): Promise<MemoryParseResult> => {
  const db = getDb();
  for (let attempt = 0; attempt < MEMORY_WRITE_ATTEMPTS; attempt += 1) {
    const [row] = await db
      .select({ context: projectMemory.context, rules: projectMemory.rules, version: projectMemory.version })
      .from(projectMemory)
      .where(eq(projectMemory.projectId, projectId))
      .limit(1);
    const merged = mergeMemoryUpdate(row ?? { context: "", rules: [] }, update);
    if (!merged.ok) return merged;

    const values = { context: merged.memory.context, rules: merged.memory.rules, updatedAt: new Date() };
    const written = row
      ? await db
          .update(projectMemory)
          .set({ ...values, version: row.version + 1 })
          .where(and(eq(projectMemory.projectId, projectId), eq(projectMemory.version, row.version)))
          .returning({ projectId: projectMemory.projectId })
      : await db
          .insert(projectMemory)
          .values({ projectId, ...values, version: 1 })
          .onConflictDoNothing()
          .returning({ projectId: projectMemory.projectId });
    if (written.length > 0) return merged;
  }
  return { ok: false, error: "The memory kept changing while saving. Try again." };
};

/** Stores an agent's arrangement for open editors to apply. Callers check ownership. */
/**
 * Replaces the stored rows with `update(previous, at)`, read and written under
 * the project lock so two parallel arrange_canvas calls cannot each drop the
 * other's rows. `at` is the write's time, stamped on the rows it adds.
 */
export const updateCanvasArrangement = (
  projectId: string,
  update: (previous: ArrangementRows | null, at: string) => ArrangementRows,
) =>
  getDb().transaction(async (tx) => {
    await lockProjectTabs(tx, projectId);
    const [row] = await tx
      .select({ rows: projectAgentState.canvasArrangement })
      .from(projectAgentState)
      .where(eq(projectAgentState.projectId, projectId))
      .limit(1);
    const at = new Date();
    const arrangement = { canvasArrangement: update(row?.rows ?? null, at.toISOString()), canvasArrangedAt: at };
    await tx
      .insert(projectAgentState)
      .values({ projectId, ...arrangement })
      .onConflictDoUpdate({ target: projectAgentState.projectId, set: arrangement });
  });

/**
 * The project's last arrangement, or null when it has none or none newer than
 * `since`. The editor reads it on load and on every page poll, so a database
 * without the column yet reads as no arrangement. Callers check ownership.
 */
export const getCanvasArrangement = async (
  projectId: string,
  since?: Date,
): Promise<CanvasArrangement | null> => {
  try {
    const [row] = await getDb()
      .select({ rows: projectAgentState.canvasArrangement, arrangedAt: projectAgentState.canvasArrangedAt })
      .from(projectAgentState)
      .where(
        and(
          eq(projectAgentState.projectId, projectId),
          since ? gt(projectAgentState.canvasArrangedAt, since) : undefined,
        ),
      )
      .limit(1);
    return row?.rows && row.arrangedAt ? { rows: row.rows, arrangedAt: row.arrangedAt.toISOString() } : null;
  } catch (error) {
    if (isMissingRelationError(error)) return null;
    throw error;
  }
};

/**
 * Remembers the user's pick. An HTML project's is a page and maybe an element
 * in it; a design project's is the ids of its selected layers, comma joined,
 * with no page.
 */
export const saveCanvasSelection = async (
  projectId: string,
  userId: string,
  pageId: string | null,
  nodeId: string | null,
) => {
  const selection = { pageId, nodeId, selectedAt: new Date() };
  await getDb()
    .insert(projectSelections)
    .values({ projectId, userId, ...selection })
    .onConflictDoUpdate({ target: [projectSelections.projectId, projectSelections.userId], set: selection });
};

/**
 * The user's most recent pick, in one project or across all they can edit.
 * The projects shared with them are read each time, so someone taken off one
 * no longer sees it here.
 */
export const getCanvasSelection = async (userId: string, projectId?: string) => {
  const sharedIds = await listSharedProjectIds(userId);
  const [row] = await getDb()
    .select({
      projectId: projects.id,
      projectTitle: projects.title,
      pageId: projectSelections.pageId,
      nodeId: projectSelections.nodeId,
      selectedAt: projectSelections.selectedAt,
    })
    .from(projectSelections)
    .innerJoin(projects, eq(projects.id, projectSelections.projectId))
    .where(
      and(
        eq(projectSelections.userId, userId),
        or(eq(projects.userId, userId), sharedIds.length > 0 ? inArray(projects.id, sharedIds) : undefined),
        eq(projects.status, "active"),
        // A design project's selection has node ids and no page.
        or(isNotNull(projectSelections.pageId), isNotNull(projectSelections.nodeId)),
        projectId ? eq(projects.id, projectId) : undefined,
      ),
    )
    .orderBy(desc(projectSelections.selectedAt))
    .limit(1);
  return row ?? null;
};

/**
 * Records `html` as what the agent last wrote to the page. With `previousHtml`
 * it only moves a baseline that still equals it, so a patch after the user
 * edited by hand leaves those edits to report. Never throws: a lost baseline
 * must not fail the write. Callers check ownership.
 */
export const setAgentBaseline = async (pageId: string, html: string, previousHtml?: string) => {
  const db = getDb();
  try {
    if (previousHtml === undefined) {
      await db
        .insert(projectPageAgentBaselines)
        .values({ pageId, htmlContent: html })
        .onConflictDoUpdate({
          target: projectPageAgentBaselines.pageId,
          set: { htmlContent: html, updatedAt: new Date() },
        });
      return;
    }
    await db
      .update(projectPageAgentBaselines)
      .set({ htmlContent: html, updatedAt: new Date() })
      .where(
        and(
          eq(projectPageAgentBaselines.pageId, pageId),
          eq(projectPageAgentBaselines.htmlContent, previousHtml),
        ),
      );
  } catch (error) {
    if (!isMissingRelationError(error)) logger.error("agent_baseline_save_failed", { error });
  }
};

/** The HTML the agent last wrote to the page, or null when none is recorded. Callers check ownership. */
export const getAgentBaseline = async (pageId: string) => {
  try {
    const [row] = await getDb()
      .select({ htmlContent: projectPageAgentBaselines.htmlContent })
      .from(projectPageAgentBaselines)
      .where(eq(projectPageAgentBaselines.pageId, pageId))
      .limit(1);
    return row?.htmlContent ?? null;
  } catch (error) {
    if (isMissingRelationError(error)) return null;
    throw error;
  }
};
