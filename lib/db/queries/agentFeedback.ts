import { and, eq, isNull } from "drizzle-orm";
import type { WaitState } from "@/lib/agentFeedback";
import { getDb } from "@/lib/db/client";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { listProjectCommentsWithPages } from "@/lib/db/queries/reviews";
import { projectAgentWaits, projectComments, projectCommentSends } from "@/lib/db/schema";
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

/**
 * Hands over every comment sent and not yet taken, or null when there is none.
 * Two agents waiting at once never get the same one. Reading them is part of
 * the transaction, so a failure leaves them queued.
 */
export const takeSentComments = async (projectId: string) =>
  getDb().transaction(async (tx) => {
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
    return (await listProjectCommentsWithPages(projectId, tx)).filter((comment) => ids.has(comment.id));
  });

export const getAgentWait = async (projectId: string): Promise<WaitState | null> => {
  const [row] = await getDb()
    .select({ quietWaits: projectAgentWaits.quietWaits, updatedAt: projectAgentWaits.updatedAt })
    .from(projectAgentWaits)
    .where(eq(projectAgentWaits.projectId, projectId));
  return row ?? null;
};

export const saveAgentWait = async (
  projectId: string,
  wait: { quietWaits: number; listeningUntil: Date | null },
) => {
  const values = { ...wait, updatedAt: new Date() };
  await getDb()
    .insert(projectAgentWaits)
    .values({ projectId, ...values })
    .onConflictDoUpdate({ target: projectAgentWaits.projectId, set: values });
};
