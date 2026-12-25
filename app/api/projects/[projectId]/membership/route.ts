import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { leaveProject } from "@/lib/db/queries/members";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

/** Leaves a project someone else shared. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId } = await context.params;
    if (!isUuid(projectId) || !(await leaveProject(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.error("projects_leave_failed", { error });
    return NextResponse.json({ error: "Failed to leave the project." }, { status: 500 });
  }
}
