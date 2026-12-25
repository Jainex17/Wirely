import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { WaitState } from "@/lib/agentFeedback";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { listProjectCommentsWithPages } from "@/lib/db/queries/reviews";
import { projectAgentWaits, projectComments, projectCommentSends, projects } from "@/lib/db/schema";
import type { CommentAgentStatus } from "@/lib/projectComments";

/** What the editor shows about sent comments. Empty before the migration runs. Callers check ownership. */
export const getAgentFeedbackState = async (projectId: string) => {
  const db = getDb();
  try {
    const [sends, [wait]] = await Promise.all([
      db
        .select({ commentId: projectCommentSends.commentId, deliveredAt: projectCommentSends.deliveredAt })
        .from(projectCommentSends)
        .where(eq(projectCommentSends.projectId, projectId)),
      db
        .select({ listeningUntil: projectAgentWaits.listeningUntil })
        .from(projectAgentWaits)
        .where(eq(projectAgentWaits.projectId, projectId)),
    ]);
    return {
      statusByComment: new Map(
        sends.map((send): [string, CommentAgentStatus] => [send.commentId, send.deliveredAt ? "delivered" : "queued"]),
      ),
      isListening: (wait?.listeningUntil?.getTime() ?? 0) > Date.now(),
    };
  } catch (error) {
    if (isMissingRelationError(error)) return { statusByComment: new Map<string, CommentAgentStatus>(), isListening: false };
    throw error;
  }
};

/** Queues a comment for the agent, again if one already took it. False when it is not on the project. */
export const sendCommentToAgent = async (projectId: string, commentId: string) => {
  const db = getDb();
  const [comment] = await db
    .select({ id: projectComments.id })
    .from(projectComments)
    .where(and(eq(projectComments.id, commentId), eq(projectComments.projectId, projectId)));
  if (!comment) return false;
  const send = { sentAt: new Date(), deliveredAt: null };
  await db
    .insert(projectCommentSends)
    .values({ commentId, projectId, ...send })
    .onConflictDoUpdate({ target: projectCommentSends.commentId, set: send });
  return true;
};

/** Takes back a comment no agent has taken yet. False when it is too late. */
export const cancelCommentSend = async (projectId: string, commentId: string) => {
  const cancelled = await getDb()
    .delete(projectCommentSends)
    .where(
      and(
        eq(projectCommentSends.commentId, commentId),
        eq(projectCommentSends.projectId, projectId),
        isNull(projectCommentSends.deliveredAt),
      ),
    )
    .returning({ commentId: projectCommentSends.commentId });
  return cancelled.length > 0;
};

export type TakeResult =
  | { kind: "comments"; comments: Awaited<ReturnType<typeof listProjectCommentsWithPages>> }
  /** Another call is waiting now. */
  | { kind: "replaced" }
  /** The client cancelled this call. */
  | { kind: "cancelled" };

/**
 * Hands every comment sent and not yet taken to the wait `waitId`, or null when
 * there is none. A client that cancels a call can leave its request open, so a
 * wait takes nothing once it is not the current one. The row lock holds a cancel
 * or a newer wait off until this is done. Reading the comments is part of the
 * transaction, so a failure leaves them queued.
 */
export const takeSentComments = async (projectId: string, waitId: string): Promise<TakeResult | null> =>
  getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ waitId: projectAgentWaits.waitId })
      .from(projectAgentWaits)
      .where(eq(projectAgentWaits.projectId, projectId))
      .for("update");
    if (current?.waitId !== waitId) return current?.waitId ? { kind: "replaced" } : { kind: "cancelled" };

    const taken = await tx
      .update(projectCommentSends)
      .set({ deliveredAt: new Date() })
      .from(projectComments)
      .where(
        and(
          eq(projectCommentSends.projectId, projectId),
          isNull(projectCommentSends.deliveredAt),
          eq(projectComments.id, projectCommentSends.commentId),
          isNull(projectComments.resolvedAt),
        ),
      )
      .returning({ commentId: projectCommentSends.commentId });
    if (taken.length === 0) return null;
    const ids = new Set(taken.map((row) => row.commentId));
    const comments = await listProjectCommentsWithPages(projectId, tx);
    return { kind: "comments", comments: comments.filter((comment) => ids.has(comment.id)) };
  });

export const getAgentWait = async (projectId: string): Promise<WaitState | null> => {
  const [row] = await getDb()
    .select({ quietWaits: projectAgentWaits.quietWaits, updatedAt: projectAgentWaits.updatedAt })
    .from(projectAgentWaits)
    .where(eq(projectAgentWaits.projectId, projectId));
  return row ?? null;
};

/** Makes a wait the project's current one. */
export const startAgentWait = async (
  projectId: string,
  wait: { waitId: string | null; requestId: string | null; quietWaits: number; listeningUntil: Date | null },
) => {
  const values = { ...wait, updatedAt: new Date() };
  await getDb()
    .insert(projectAgentWaits)
    .values({ projectId, ...values })
    .onConflictDoUpdate({ target: projectAgentWaits.projectId, set: values });
};

/** Ends a wait. Changes nothing when a newer one took its place. */
export const endAgentWait = async (
  projectId: string,
  waitId: string,
  end: { quietWaits: number; listeningUntil: Date | null },
) => {
  await getDb()
    .update(projectAgentWaits)
    .set({ ...end, waitId: null, requestId: null, updatedAt: new Date() })
    .where(and(eq(projectAgentWaits.projectId, projectId), eq(projectAgentWaits.waitId, waitId)));
};

/**
 * Ends the user's wait a client cancelled. Two of the user's agents can use the
 * same request id. The other one's wait then ends too, and is told to call again.
 */
export const cancelAgentWait = async (userId: string, requestId: string) => {
  const db = getDb();
  await db
    .update(projectAgentWaits)
    .set({ waitId: null, requestId: null, listeningUntil: null, updatedAt: new Date() })
    .where(
      and(
        eq(projectAgentWaits.requestId, requestId),
        inArray(projectAgentWaits.projectId, db.select({ id: projects.id }).from(projects).where(eq(projects.userId, userId))),
      ),
    );
};

/** Forgets that an agent took a comment, for one reopened after the agent resolved it. */
export const clearDeliveredSend = async (commentId: string) => {
  try {
    await getDb()
      .delete(projectCommentSends)
      .where(and(eq(projectCommentSends.commentId, commentId), isNotNull(projectCommentSends.deliveredAt)));
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
  }
};
