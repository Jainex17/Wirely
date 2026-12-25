import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { getAgentFeedbackState, sendCommentToAgent } from "@/lib/db/queries/agentFeedback";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { createProjectComment, listProjectComments } from "@/lib/db/queries/reviews";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { parseCommentInput } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

/** Comments on a project the user can edit, for the pins on the canvas. */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }

    const { projectId } = await context.params;
    // Polled by the open editor, so the ownership check and the read share one
    // round trip. A failed check drops what the read returned.
    const [project, comments, agent] = await Promise.all([
      getProjectForUser(projectId, sessionUser.id),
      listProjectComments(projectId),
      getAgentFeedbackState(projectId),
    ]);
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    // Sending goes to the owner's agent, so only the owner sees how it went.
    const isOwner = project.role === "owner";
    return NextResponse.json(
      {
        comments: comments.map((comment) => ({
          ...comment,
          agent: isOwner ? (agent.statusByComment.get(comment.id) ?? null) : null,
        })),
        isAgentListening: isOwner && agent.isListening,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    // Before the comments migration runs there is nothing to show.
    if (isMissingRelationError(error)) return NextResponse.json({ comments: [] });
    logger.error("projects_comments_list_failed", { error });
    return NextResponse.json({ error: "Failed to load comments." }, { status: 500 });
  }
}

/**
 * The owner or an editor pins a comment from the editor, on a picked element or a whole
 * page, without a review link. An MCP agent reads it with list_comments, or
 * gets it from wait_for_feedback when the owner's body has `sendToAgent`.
 */
export async function POST(request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }

    const parsedBody = await readJsonBodyWithLimit(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = parseCommentInput(parsedBody.data);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const { projectId } = await context.params;
    const project = await getProjectForUser(projectId, sessionUser.id);
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const comment = await createProjectComment({
      projectId: project.id,
      authorUserId: sessionUser.id,
      input: parsed.input,
    });
    if (!comment) {
      return NextResponse.json({ error: "Frame not found." }, { status: 404 });
    }
    if (parsedBody.data.sendToAgent !== true || project.role !== "owner") return NextResponse.json({ comment }, { status: 201 });
    // The comment is saved by now. Failing the request would have the user
    // post it twice, so the answer says it was not sent instead.
    const isSent = await sendCommentToAgent(project.id, comment.id).catch((error: unknown) => {
      logger.error("projects_comment_send_failed", { error });
      return false;
    });
    return NextResponse.json({ comment: { ...comment, agent: isSent ? "queued" : null } }, { status: 201 });
  } catch (error) {
    logger.error("projects_comment_create_failed", { error });
    return NextResponse.json({ error: "Failed to add the comment." }, { status: 500 });
  }
}
