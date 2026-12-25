import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { getOwnedProject } from "@/lib/db/queries/access";
import { inviteProjectMember, listProjectMembers } from "@/lib/db/queries/members";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";
import { MAX_MEMBERS, parseInviteEmail } from "@/lib/projectMembers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

const failed = (error: unknown, event: string, message: string) => {
  if (isMissingRelationError(error)) {
    return NextResponse.json({ error: "Inviting people needs a database migration on this server." }, { status: 503 });
  }
  logger.error(event, { error });
  return NextResponse.json({ error: message }, { status: 500 });
};

const loadOwnedProject = async (context: RouteContext) => {
  const sessionUser = await getRequestSessionUser();
  if (!sessionUser) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  const { projectId } = await context.params;
  const project = isUuid(projectId) ? await getOwnedProject(projectId, sessionUser.id) : null;
  return project ?? NextResponse.json({ error: "Project not found." }, { status: 404 });
};

/** The people on the owner's project and the invites still open. */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const project = await loadOwnedProject(context);
    if (project instanceof Response) return project;
    return NextResponse.json(
      { members: await listProjectMembers(project.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failed(error, "projects_members_list_failed", "Failed to load people.");
  }
}

/** Invites an email to edit. Wirely sends no email: the owner passes the link on. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const project = await loadOwnedProject(context);
    if (project instanceof Response) return project;
    const parsed = await readJsonBodyWithLimit(request);
    if (!parsed.ok) return parsed.response;
    const email = parseInviteEmail(parsed.data.email);
    if (!email) return NextResponse.json({ error: "Enter an email address." }, { status: 400 });

    const invite = await inviteProjectMember(project.id, email);
    if (!invite) {
      return NextResponse.json({ error: `A project can have ${MAX_MEMBERS} people.` }, { status: 409 });
    }
    return NextResponse.json({ id: invite.id }, { status: 201 });
  } catch (error) {
    return failed(error, "projects_members_invite_failed", "Failed to invite them.");
  }
}
