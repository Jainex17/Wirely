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

const loadProject = async (context: RouteContext) => {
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

/** Resolves or reopens a comment. The owner can also send it to their agent, or take that back. */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const loaded = await loadProject(context);
    if ("response" in loaded) return loaded.response;
    const { project, commentId } = loaded;

    const parsed = await readJsonBodyWithLimit<{ resolved?: unknown; sendToAgent?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    const { resolved, sendToAgent } = parsed.data;

    if (typeof sendToAgent === "boolean") {
      if (project.role !== "owner") {
        return NextResponse.json({ error: "Only the project's owner can send comments to an agent." }, { status: 403 });
      }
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

/** Deletes a comment. The owner can delete any, an editor their own. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const loaded = await loadProject(context);
    if ("response" in loaded) return loaded.response;

    const deleted = await deleteProjectComment({
      projectId: loaded.project.id,
      commentId: loaded.commentId,
      userId: loaded.userId,
      isOwner: loaded.project.role === "owner",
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
