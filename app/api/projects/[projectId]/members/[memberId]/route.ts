import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { getOwnedProject } from "@/lib/db/queries/access";
import { removeProjectMember } from "@/lib/db/queries/members";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string; memberId: string }>;
}

/** The owner takes someone off the project, or takes an invite back. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId, memberId } = await context.params;
    if (!isUuid(projectId) || !isUuid(memberId) || !(await getOwnedProject(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    // Gone already is what the owner asked for.
    await removeProjectMember(projectId, memberId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.error("projects_members_remove_failed", { error });
    return NextResponse.json({ error: "Failed to remove them." }, { status: 500 });
  }
}
