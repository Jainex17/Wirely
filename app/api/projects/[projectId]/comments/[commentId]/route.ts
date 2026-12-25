import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { cancelCommentSend, clearDeliveredSend, sendCommentToAgent } from "@/lib/db/queries/agentFeedback";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { deleteProjectComment, setProjectCommentResolved } from "@/lib/db/queries/reviews";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string; commentId: string }>;
}

const loadOwnedProject = async (context: RouteContext) => {
  const sessionUser = await getRequestSessionUser();
  if (!sessionUser) {
    return { response: NextResponse.json({ error: "Unauthenticated" }, { status: 401 }) };
  }
  const { projectId, commentId } = await context.params;
  const project = isUuid(commentId) ? await getProjectForUser(projectId, sessionUser.id) : null;
  if (!project) {
    return { response: NextResponse.json({ error: "Project not found." }, { status: 404 }) };
  }
  return { project, commentId, userId: sessionUser.id };
};

/** Resolves or reopens a comment, or sends it to the owner's agent or takes that back. Owner only. */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const owned = await loadOwnedProject(context);
    if ("response" in owned) return owned.response;
    const { project, commentId } = owned;

    const parsed = await readJsonBodyWithLimit<{ resolved?: unknown; sendToAgent?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    const { resolved, sendToAgent } = parsed.data;

    if (typeof sendToAgent === "boolean") {
      const isDone = sendToAgent
        ? await sendCommentToAgent(project.id, commentId)
        : await cancelCommentSend(project.id, commentId);
      if (isDone) return NextResponse.json({ ok: true });
      return sendToAgent
        ? NextResponse.json({ error: "Comment not found." }, { status: 404 })
        : NextResponse.json({ error: "Your agent already has this comment." }, { status: 409 });
    }
    if (typeof resolved !== "boolean") {
      return NextResponse.json({ error: "Send resolved or sendToAgent as a boolean." }, { status: 400 });
    }

    if (!(await setProjectCommentResolved({ projectId: project.id, commentId, resolved }))) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }
    if (!resolved) await clearDeliveredSend(commentId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ error: "Sending to an agent is not set up on this server yet." }, { status: 503 });
    }
    logger.error("projects_comment_update_failed", { error });
    return NextResponse.json({ error: "Failed to update the comment." }, { status: 500 });
  }
}

/** Deletes any comment on the project. Owner only. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const owned = await loadOwnedProject(context);
    if ("response" in owned) return owned.response;

    const deleted = await deleteProjectComment({
      projectId: owned.project.id,
      commentId: owned.commentId,
      userId: owned.userId,
      isOwner: true,
    });
    if (!deleted) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.error("projects_comment_delete_failed", { error });
    return NextResponse.json({ error: "Failed to delete the comment." }, { status: 500 });
  }
}
