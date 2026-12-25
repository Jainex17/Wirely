import { and, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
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

/** Who wrote a comment and whether it is resolved. Null when it is not on the project. */
export const getCommentAuthor = async (projectId: string, commentId: string) => {
  const [comment] = await getDb()
    .select({ authorUserId: projectComments.authorUserId, resolvedAt: projectComments.resolvedAt })
    .from(projectComments)
    .where(and(eq(projectComments.id, commentId), eq(projectComments.projectId, projectId)));
  return comment ?? null;
};

/**
 * Resolves a comment on the strength of the owner having sent it to the agent.
 * False when they did not. The lock on the send makes a cancel wait for this or
 * this for the cancel, so a send the owner took back never closes a comment.
 */
export const resolveSentComment = async (projectId: string, commentId: string) => {
  try {
    return await getDb().transaction(async (tx) => {
      // The comment first, as deleting one does, or the two could deadlock.
      const comment = and(eq(projectComments.id, commentId), eq(projectComments.projectId, projectId));
      await tx.select({ id: projectComments.id }).from(projectComments).where(comment).for("update");
      const [send] = await tx
        .select({ commentId: projectCommentSends.commentId })
        .from(projectCommentSends)
        .where(and(eq(projectCommentSends.commentId, commentId), eq(projectCommentSends.projectId, projectId)))
        .for("update");
      if (!send) return false;
      await tx.update(projectComments).set({ resolvedAt: new Date() }).where(comment);
      return true;
    });
  } catch (error) {
    if (isMissingRelationError(error)) return false;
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
 * or a newer wait off until this is done. Taking comments ends the wait, in the
 * same transaction as reading them, so a failure leaves them queued.
 */
export const takeSentComments = async (projectId: string, waitId: string): Promise<TakeResult | null> =>
  getDb().transaction(async (tx) => {
    const [current] = await tx
      .select({ waitId: projectAgentWaits.waitId })
      .from(projectAgentWaits)
      .where(eq(projectAgentWaits.projectId, projectId))
      .for("update");
    if (current?.waitId !== waitId) return current?.waitId ? { kind: "replaced" } : { kind: "cancelled" };

    const at = new Date();
    const taken = await tx
      .update(projectCommentSends)
      .set({ deliveredAt: at })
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
    // Keeps the request id and the time, which is how a late cancel finds what
    // this handed over.
    await tx
      .update(projectAgentWaits)
      .set({ waitId: null, listeningUntil: null, quietWaits: 0, updatedAt: at })
      .where(eq(projectAgentWaits.projectId, projectId));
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

/** A client cancels only a call it still waits on, so a cancel this long after the answer is about another call. */
const CROSSED_CANCEL_MS = 10_000;

/**
 * Ends the user's wait a client cancelled. When the wait answered with comments
 * while the cancel was on its way, nobody read them, so they are queued again.
 * False when there is no such wait, or not yet.
 *
 * `requestId` includes the client's session, since two agents number their
 * calls alike.
 */
export const cancelAgentWait = async (userId: string, requestId: string) => {
  const db = getDb();
  const isTheirs = and(
    eq(projectAgentWaits.requestId, requestId),
    inArray(projectAgentWaits.projectId, db.select({ id: projects.id }).from(projects).where(eq(projects.userId, userId))),
  );
  const ended = await db
    .update(projectAgentWaits)
    .set({ waitId: null, requestId: null, listeningUntil: null, updatedAt: new Date() })
    .where(and(isTheirs, isNotNull(projectAgentWaits.waitId)))
    .returning({ projectId: projectAgentWaits.projectId });
  if (ended.length > 0) return true;

  const crossed = await db
    .select({ projectId: projectAgentWaits.projectId, at: projectAgentWaits.updatedAt })
    .from(projectAgentWaits)
    .where(and(isTheirs, gt(projectAgentWaits.updatedAt, new Date(Date.now() - CROSSED_CANCEL_MS))));
  for (const { projectId, at } of crossed) {
    await db
      .update(projectCommentSends)
      .set({ deliveredAt: null })
      .where(and(eq(projectCommentSends.projectId, projectId), eq(projectCommentSends.deliveredAt, at)));
  }
  return crossed.length > 0;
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
