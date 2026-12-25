import { and, asc, desc, eq, getTableColumns, gt, ilike, inArray, ne, or, type SQL, sql, TransactionRollbackError } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { getProjectForUser, roleColumn, sharedProjectIds } from "@/lib/db/queries/access";
import { getCanvasArrangement, getDesignTokens } from "@/lib/db/queries/agentState";
import { getComponentsStamp, getReferencedComponents } from "@/lib/db/queries/components";
import { snapshotPageBeforeWrite } from "@/lib/db/queries/pageVersions";
import { readProjectTabRows, resolveNewPageTab, writePageTab } from "@/lib/db/queries/tabs";
import { COMPONENT_ATTRIBUTE, syncComponents } from "@/lib/components";
import { applyDesignTokens, type DesignTokens } from "@/lib/designTokens";
import { takeChangeBatch } from "@/lib/pageChanges";
import { resolvePageTabs } from "@/lib/projectTabs";
import {
  conversationMessages,
  conversations,
  projectComments,
  projectPageCreators,
  projectPages,
  projects,
  type ConversationRole,
  type ProjectStatus,
} from "@/lib/db/schema";
import { PAGE_HTML_MAX_CHARS, type PageDeviceType } from "@/lib/types";

/**
 * Creates a project with its conversation and one empty HTML page. Its design
 * canvas is made the first time it is used.
 */
export const createProject = async (userId: string, title: string) => {
  const db = getDb();

  const [project] = await db.insert(projects).values({ userId, title }).returning();

  if (!project) {
    throw new Error("Unable to create project.");
  }

  const [page] = await db
    .insert(projectPages)
    .values({
      projectId: project.id,
      title: "Frame 1",
      sortOrder: 0,
    })
    .returning();

  const [conversation] = await db
    .insert(conversations)
    .values({ projectId: project.id })
    .returning();

  return { project, page, conversation };
};

// The home page renders recent projects as a flat list, so cap the query and
// report the true active total alongside it; the UI shows "50+" when capped.
export { getProjectForUser };

export const PROJECT_HISTORY_LIMIT = 50;

// The user's own projects and the ones shared with them. `titleQuery` narrows the list to titles containing it, so the MCP agent can
// find a project that has fallen past the limit.
export const listProjectsForUser = async (
  userId: string,
  limit: number = PROJECT_HISTORY_LIMIT,
  titleQuery?: string,
) => {
  const db = getDb();
  const list = (isTheirs: SQL | undefined) => db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      role: roleColumn(userId),
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
      totalActive: sql<number>`(count(*) over ())::int`,
    })
    .from(projects)
    .where(
      and(
        isTheirs,
        eq(projects.status, "active"),
        titleQuery ? ilike(projects.title, `%${titleQuery.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
      ),
    )
    // A search for a name the user gave puts the project called exactly that first.
    .orderBy(
      ...(titleQuery ? [desc(sql`lower(${projects.title}) = lower(${titleQuery})`)] : []),
      desc(projects.updatedAt),
    )
    .limit(limit);
  const isOwned = eq(projects.userId, userId);
  try {
    return await list(or(isOwned, inArray(projects.id, sharedProjectIds(userId))));
  } catch (error) {
    if (isMissingRelationError(error)) return list(isOwned);
    throw error;
  }
};

/** The first few pages of a project, for its home page thumbnail. */
export const listProjectPreviewPages = async ({
  projectId,
  userId,
  limit,
}: {
  projectId: string;
  userId: string;
  limit: number;
}) => {
  const [project, pages] = await Promise.all([
    getProjectForUser(projectId, userId),
    getDb()
      .select({
        id: projectPages.id,
        title: projectPages.title,
        deviceType: projectPages.deviceType,
        htmlContent: projectPages.htmlContent,
      })
      .from(projectPages)
      .where(eq(projectPages.projectId, projectId))
      .orderBy(asc(projectPages.sortOrder))
      .limit(limit),
  ]);
  return project ? pages : [];
};

export const getProjectDetailForUser = async (projectId: string, userId: string) => {
  const db = getDb();

  // The editor waits on this before it can paint, so all four reads go out in
  // one round trip. Pages and messages of a project the user does not own are
  // read but dropped by the ownership check before anything is returned.
  const [project, pages, messages, tabRows] = await Promise.all([
    getProjectForUser(projectId, userId),
    db
      .select()
      .from(projectPages)
      .where(eq(projectPages.projectId, projectId))
      .orderBy(asc(projectPages.sortOrder)),
    db
      .select({ ...getTableColumns(conversationMessages) })
      .from(conversationMessages)
      .innerJoin(conversations, eq(conversationMessages.conversationId, conversations.id))
      .where(eq(conversations.projectId, projectId))
      .orderBy(desc(conversationMessages.createdAt))
      .limit(80),
    readProjectTabRows(db, projectId),
  ]);
  if (!project) return null;

  return {
    project,
    pages,
    messages: [...messages].reverse(),
    ...resolvePageTabs({ projectId, ...tabRows, pageIds: pages.map((page) => page.id) }),
  };
};

// The prototype viewer needs page HTML and the project title only. The full
// project detail would drag the conversation history into a route that never
// reads it, so playback loads through this narrower path.
export const getProjectPlaybackForUser = async (projectId: string, userId: string) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return null;

  const pages = await db
    .select({
      id: projectPages.id,
      title: projectPages.title,
      htmlContent: projectPages.htmlContent,
      deviceType: projectPages.deviceType,
    })
    .from(projectPages)
    .where(eq(projectPages.projectId, projectId))
    .orderBy(asc(projectPages.sortOrder));

  return { projectTitle: project.title, pages };
};

export const createProjectPage = async ({
  projectId,
  title,
  sortOrder,
  id,
}: {
  projectId: string;
  title: string;
  sortOrder: number;
  id?: string;
}) => {
  const db = getDb();

  const [page] = await db
    .insert(projectPages)
    .values({
      ...(id ? { id } : {}),
      projectId,
      title,
      sortOrder,
    })
    .returning();

  return page ?? null;
};

export const touchProjectUpdatedAt = async (projectId: string) => {
  const db = getDb();
  await db
    .update(projects)
    .set({ updatedAt: new Date() })
    .where(eq(projects.id, projectId));
};

export const getProjectPageForUser = async ({
  projectId,
  pageId,
  userId,
}: {
  projectId: string;
  pageId: string;
  userId: string;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return null;

  const [page] = await db
    .select()
    .from(projectPages)
    .where(and(eq(projectPages.projectId, projectId), eq(projectPages.id, pageId)))
    .limit(1);

  return page ?? null;
};

/** No ownership check. Only for callers that verified access another way, like a signed share link. */
export const getProjectPageById = async (pageId: string) => {
  const [page] = await getDb()
    .select()
    .from(projectPages)
    .where(eq(projectPages.id, pageId))
    .limit(1);
  return page ?? null;
};

export const listProjectPagesForUser = async ({
  projectId,
  userId,
}: {
  projectId: string;
  userId: string;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return [];

  return db
    .select()
    .from(projectPages)
    .where(eq(projectPages.projectId, projectId))
    .orderBy(asc(projectPages.sortOrder));
};

/**
 * What the open editor polls to pick up page writes it did not make, such as an
 * MCP agent editing the canvas. Only pages written after `since` carry their
 * HTML; every id comes back so the client can drop pages deleted elsewhere,
 * since a deleted row leaves nothing to find by timestamp. The tabs and every
 * page's tab come back whole each time, since moving a page to another tab
 * does not touch the page row's timestamp.
 */
export const listProjectPageChangesForUser = async ({
  projectId,
  userId,
  since,
}: {
  projectId: string;
  userId: string;
  since: Date;
}) => {
  const db = getDb();
  // The editor polls this every few seconds, so the ownership check shares the
  // round trip with the reads and a failed check drops what they returned.
  const [project, idRows, changed, arrangement, tabRows, componentsStamp] = await Promise.all([
    getProjectForUser(projectId, userId),
    db
      .select({ id: projectPages.id })
      .from(projectPages)
      .where(eq(projectPages.projectId, projectId))
      .orderBy(asc(projectPages.sortOrder)),
    db
      .select({
        id: projectPages.id,
        title: projectPages.title,
        htmlContent: projectPages.htmlContent,
        deviceType: projectPages.deviceType,
        updatedAt: projectPages.updatedAt,
      })
      .from(projectPages)
      .where(and(eq(projectPages.projectId, projectId), gt(projectPages.updatedAt, since)))
      .orderBy(asc(projectPages.sortOrder)),
    getCanvasArrangement(projectId, since),
    readProjectTabRows(db, projectId),
    getComponentsStamp(projectId),
  ]);
  if (!project) return null;

  const pageIds = idRows.map((row) => row.id);
  const { batch, resumeFrom } = takeChangeBatch(changed);
  return {
    projectTitle: project.title,
    pageIds,
    changed: batch,
    resumeFrom,
    arrangement,
    componentsStamp,
    ...resolvePageTabs({ projectId, ...tabRows, pageIds }),
  };
};

/**
 * The HTML to store for a page: component copies brought up to date and the
 * project's tokens applied. Every page write goes through it, whoever wrote the
 * HTML, so an editor saving a page it loaded before a component changed, or a
 * restored version, cannot bring the old component back.
 */
export const finishPageHtml = async (projectId: string, html: string, tokens?: DesignTokens | null) => {
  const [components, currentTokens] = await Promise.all([
    getReferencedComponents(projectId, html),
    tokens === undefined ? getDesignTokens(projectId) : tokens,
  ]);
  return applyDesignTokens(syncComponents(html, components, PAGE_HTML_MAX_CHARS), currentTokens);
};

/**
 * Finishes a page again right after it was written. A component changed between
 * reading it and writing the page has already gone through the project's pages,
 * so nothing else would bring this one up to date.
 */
const settlePage = async <Page extends { id: string; projectId: string; htmlContent: string }>(page: Page) => {
  if (!page.htmlContent.includes(COMPONENT_ATTRIBUTE)) return page;
  const html = await finishPageHtml(page.projectId, page.htmlContent);
  if (html === page.htmlContent) return page;
  const [settled] = await getDb()
    .update(projectPages)
    .set({ htmlContent: html, updatedAt: new Date() })
    .where(and(eq(projectPages.id, page.id), eq(projectPages.htmlContent, page.htmlContent)))
    .returning({ htmlContent: projectPages.htmlContent });
  if (!settled) return page;
  await touchProjectUpdatedAt(page.projectId);
  return { ...page, htmlContent: settled.htmlContent };
};

const isForeignKeyViolation = (error: unknown) => {
  const candidate = error as { code?: string; cause?: { code?: string } } | null;
  return candidate?.code === "23503" || candidate?.cause?.code === "23503";
};

export const createProjectPageForUser = async ({
  projectId,
  userId,
  title,
  deviceType,
  htmlContent,
  tabId,
}: {
  projectId: string;
  userId: string;
  title: string;
  deviceType?: PageDeviceType;
  /** Pre-sanitized HTML. Callers must run `sanitizeIframeHtml` first. */
  htmlContent?: string;
  /** The tab to put the page on. Without it, or when it is not the project's, the tab an editor showed last. */
  tabId?: string;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return null;

  const [[lastPage], resolvedTabId] = await Promise.all([
    db
      .select({ sortOrder: projectPages.sortOrder })
      .from(projectPages)
      .where(eq(projectPages.projectId, projectId))
      .orderBy(desc(projectPages.sortOrder))
      .limit(1),
    resolveNewPageTab(projectId, tabId),
  ]);

  const [created] = await db
    .insert(projectPages)
    .values({
      projectId,
      title,
      sortOrder: (lastPage?.sortOrder ?? -1) + 1,
      htmlContent: await finishPageHtml(projectId, htmlContent ?? ""),
      ...(deviceType ? { deviceType } : {}),
    })
    .returning();

  if (!created) return null;
  // The tab resolved above only on a database that has the tables. A tab
  // deleted since then fails the foreign key; the page is saved, so it stays
  // on the first tab rather than failing a request whose retry would make a
  // second copy.
  if (resolvedTabId) {
    await writePageTab(db, created.id, resolvedTabId).catch((error: unknown) => {
      if (!isForeignKeyViolation(error)) throw error;
    });
  }
  // Only an editor needs it, since the owner can delete anything.
  if (project.role === "editor") {
    await db.insert(projectPageCreators).values({ pageId: created.id, userId }).catch((error: unknown) => {
      if (!isMissingRelationError(error)) throw error;
    });
  }
  await touchProjectUpdatedAt(projectId);
  return settlePage(created);
};

const isPageCreator = async (pageId: string, userId: string) => {
  try {
    const rows = await getDb()
      .select({ pageId: projectPageCreators.pageId })
      .from(projectPageCreators)
      .where(and(eq(projectPageCreators.pageId, pageId), eq(projectPageCreators.userId, userId)));
    return rows.length > 0;
  } catch (error) {
    if (isMissingRelationError(error)) return false;
    throw error;
  }
};

export const updateProjectPageForUser = async ({
  projectId,
  pageId,
  userId,
  title,
  htmlContent,
  deviceType,
  expectedHtmlContent,
  forceSnapshot,
}: {
  projectId: string;
  pageId: string;
  userId: string;
  title?: string;
  htmlContent?: string;
  deviceType?: PageDeviceType;
  /** Writes only if the page still holds this HTML, for compare-and-swap edits. */
  expectedHtmlContent?: string;
  /** Snapshot the current HTML even if a snapshot was just taken, so a restore can be undone. */
  forceSnapshot?: boolean;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return null;

  const html =
    htmlContent !== undefined
      ? await finishPageHtml(projectId, htmlContent)
      : undefined;
  if (html !== undefined) {
    await snapshotPageBeforeWrite({ projectId, pageId, nextHtml: html, force: forceSnapshot });
  }

  const [updated] = await db
    .update(projectPages)
    .set({
      ...(title !== undefined ? { title } : {}),
      ...(html !== undefined ? { htmlContent: html } : {}),
      ...(deviceType !== undefined ? { deviceType } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(projectPages.projectId, projectId),
        eq(projectPages.id, pageId),
        expectedHtmlContent !== undefined
          ? eq(projectPages.htmlContent, expectedHtmlContent)
          : undefined,
      ),
    )
    .returning();

  if (!updated) return null;
  await touchProjectUpdatedAt(projectId);
  return html === undefined ? updated : settlePage(updated);
};

/**
 * Writes several pages' HTML in one transaction, so an element moved from one
 * page to another is never saved on neither page or on both. Each page is
 * written only if it still holds `expectedHtmlContent`, the HTML the editor
 * built the edit from, so a move never overwrites an agent's newer write.
 * Returns the updated pages, "not_found" when the project or a page is not
 * the user's, or "conflict" when a page changed since.
 */
export const updateProjectPagesHtmlForUser = async ({
  projectId,
  userId,
  pages,
}: {
  projectId: string;
  userId: string;
  pages: Array<{ pageId: string; htmlContent: string; expectedHtmlContent: string }>;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) return "not_found" as const;

  const tokens = await getDesignTokens(projectId);
  const writes = await Promise.all(
    pages.map(async ({ pageId, htmlContent, expectedHtmlContent }) => ({
      pageId,
      html: await finishPageHtml(projectId, htmlContent, tokens),
      // The editor holds the HTML it last sent, while the row holds that HTML
      // finished, so either one means nothing changed since.
      expected: [...new Set([expectedHtmlContent, await finishPageHtml(projectId, expectedHtmlContent, tokens)])],
    })),
  );
  // Version snapshots sit outside the transaction. One left behind by a
  // failed write holds HTML the page still has, which is harmless.
  for (const { pageId, html } of writes) {
    await snapshotPageBeforeWrite({ projectId, pageId, nextHtml: html });
  }

  let failure = "not_found" as "not_found" | "conflict";
  const updated = await db.transaction(async (tx) => {
    const rows = [];
    for (const { pageId, html, expected } of writes) {
      const isPage = and(eq(projectPages.projectId, projectId), eq(projectPages.id, pageId));
      const [row] = await tx
        .update(projectPages)
        .set({ htmlContent: html, updatedAt: new Date() })
        .where(and(isPage, inArray(projectPages.htmlContent, expected)))
        .returning();
      if (!row) {
        const [existing] = await tx.select({ id: projectPages.id }).from(projectPages).where(isPage);
        failure = existing ? "conflict" : "not_found";
        tx.rollback();
      }
      rows.push(row);
    }
    return rows;
  }).catch((error: unknown) => {
    // Drizzle signals tx.rollback() by throwing.
    if (error instanceof TransactionRollbackError) return null;
    throw error;
  });

  if (!updated) return failure;
  await touchProjectUpdatedAt(projectId);
  return Promise.all(updated.map(settlePage));
};

/** Deletes a page. Deleting has no undo, so an editor can only delete the ones they made. */
export const deleteProjectPageForUser = async ({
  projectId,
  pageId,
  userId,
  keepReviewerComments = false,
}: {
  projectId: string;
  pageId: string;
  userId: string;
  /** Leaves a page alone while people the owner invited have open comments on it. */
  keepReviewerComments?: boolean;
}) => {
  const db = getDb();
  const project = await getProjectForUser(projectId, userId);
  if (!project) {
    return { deleted: null, notFound: true, isLastPage: false, openReviewerComments: 0, isForbidden: false };
  }

  const [page] = await db
    .select({ id: projectPages.id })
    .from(projectPages)
    .where(and(eq(projectPages.projectId, projectId), eq(projectPages.id, pageId)))
    .limit(1);

  if (!page) {
    return { deleted: null, notFound: true, isLastPage: false, openReviewerComments: 0, isForbidden: false };
  }

  if (project.role === "editor" && !(await isPageCreator(pageId, userId))) {
    return { deleted: null, notFound: false, isLastPage: false, openReviewerComments: 0, isForbidden: true };
  }

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(projectPages)
    .where(eq(projectPages.projectId, projectId));

  if ((countRow?.count ?? 0) <= 1) {
    return { deleted: null, notFound: false, isLastPage: true, openReviewerComments: 0, isForbidden: false };
  }

  const deletePage = async (tx: Pick<typeof db, "delete">) => {
    const [row] = await tx
      .delete(projectPages)
      .where(and(eq(projectPages.projectId, projectId), eq(projectPages.id, pageId)))
      .returning();
    return row;
  };
  let openReviewerComments = 0;
  const deletePageWithoutComments = () =>
    db.transaction(async (tx) => {
      // Locking the page holds off new comments, and locking the comments holds
      // off reopening one, so none can land between the count and the delete.
      await tx.select({ id: projectPages.id }).from(projectPages).where(eq(projectPages.id, pageId)).for("update");
      const comments = await tx
        .select({ resolvedAt: projectComments.resolvedAt })
        .from(projectComments)
        .where(and(eq(projectComments.pageId, pageId), ne(projectComments.authorUserId, userId)))
        .for("update");
      openReviewerComments = comments.filter((comment) => comment.resolvedAt === null).length;
      return openReviewerComments > 0 ? undefined : deletePage(tx);
    });
  const deleted = keepReviewerComments
    ? await deletePageWithoutComments().catch((error: unknown) => {
        // No comments table yet, so no comments to keep.
        if (isMissingRelationError(error)) return deletePage(db);
        throw error;
      })
    : await deletePage(db);
  if (openReviewerComments > 0) {
    return { deleted: null, notFound: false, isLastPage: false, openReviewerComments, isForbidden: false };
  }

  if (!deleted) {
    return { deleted: null, notFound: true, isLastPage: false, openReviewerComments: 0, isForbidden: false };
  }

  await touchProjectUpdatedAt(projectId);
  return { deleted, notFound: false, isLastPage: false, openReviewerComments: 0, isForbidden: false };
};

export const updateProjectForUser = async ({
  projectId,
  userId,
  title,
  status,
}: {
  projectId: string;
  userId: string;
  title?: string;
  status?: ProjectStatus;
}) => {
  const db = getDb();

  const [updated] = await db
    .update(projects)
    .set({
      ...(title !== undefined ? { title } : {}),
      ...(status !== undefined ? { status } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .returning();

  return updated ?? null;
};

/**
 * Swaps a new project's placeholder title for the one a model wrote. It writes
 * only while the project still has the placeholder, so it never undoes a
 * rename. No ownership check: only for the request that created the project.
 */
export const replaceProjectTitle = async (projectId: string, placeholder: string, title: string) => {
  await getDb()
    .update(projects)
    .set({ title })
    .where(and(eq(projects.id, projectId), eq(projects.title, placeholder)));
};

export const appendConversationMessage = async ({
  projectId,
  role,
  content,
  targetPageId,
  planningSummary,
  selectedModelName,
  plannerModelName,
  criticModelName,
}: {
  projectId: string;
  role: ConversationRole;
  content: string;
  targetPageId?: string;
  planningSummary?: string;
  selectedModelName?: string;
  plannerModelName?: string;
  criticModelName?: string;
}) => {
  const db = getDb();

  let [conversation] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.projectId, projectId))
    .limit(1);

  if (!conversation) {
    [conversation] = await db
      .insert(conversations)
      .values({ projectId })
      .returning();
  }

  if (!conversation) {
    throw new Error("Unable to resolve conversation.");
  }

  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId: conversation.id,
      role,
      content,
      ...(planningSummary ? { planningSummary } : {}),
      ...(selectedModelName ? { selectedModelName } : {}),
      ...(plannerModelName ? { plannerModelName } : {}),
      ...(criticModelName ? { criticModelName } : {}),
      ...(targetPageId ? { targetPageId } : {}),
    })
    .returning();

  await touchProjectUpdatedAt(projectId);
  return message;
};

/**
 * The most recent assistant reply in a project's conversation.
 *
 * A local-agent run writes its summary here rather than streaming it, so the
 * polling client reads it back instead of inventing its own wording. Returns
 * null before the first reply lands.
 */
export const getLatestAssistantMessage = async (projectId: string) => {
  const db = getDb();
  const [row] = await db
    .select({ content: conversationMessages.content })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversationMessages.conversationId, conversations.id))
    .where(and(eq(conversations.projectId, projectId), eq(conversationMessages.role, "assistant")))
    .orderBy(desc(conversationMessages.createdAt))
    .limit(1);

  return row?.content ?? null;
};

export const deleteProjectForUser = async ({
  projectId,
  userId,
}: {
  projectId: string;
  userId: string;
}) => {
  const db = getDb();

  const [deleted] = await db
    .delete(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .returning();

  return deleted ?? null;
};
