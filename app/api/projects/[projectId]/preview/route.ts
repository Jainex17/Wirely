import { NextResponse } from "next/server";

import { getRequestSessionUser } from "@/lib/auth/session";
import { getProjectForUser, listProjectPreviewPages } from "@/lib/db/queries/projects";
import { etagForVersion, isEtagCurrent } from "@/lib/http/etag";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A home card shows at most this many pages of its canvas. */
const PREVIEW_PAGE_LIMIT = 3;

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

/**
 * The first HTML pages of a project, for the thumbnail on its home card. Home lists
 * titles only and each card fetches this once it scrolls into view, so the
 * home page never carries every project's HTML.
 */
export async function GET(request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }

    const { projectId } = await context.params;
    if (!isUuid(projectId)) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    // Read before the pages, never beside them. A write landing in between then
    // leaves new pages under the old tag, which the next visit replaces, and
    // not old pages under the new tag, which would stay.
    const project = await getProjectForUser(projectId, sessionUser.id);
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    // "no-cache" lets the browser keep the pages but makes it ask here first
    // each time, so a copy is never shown after signing out or to another
    // account in the same browser.
    const etag = etagForVersion(project.updatedAt);
    const headers = { "Cache-Control": "private, no-cache", ETag: etag };
    if (isEtagCurrent(request.headers.get("if-none-match"), etag)) {
      return new NextResponse(null, { status: 304, headers });
    }

    const pages = await listProjectPreviewPages({
      projectId,
      userId: sessionUser.id,
      limit: PREVIEW_PAGE_LIMIT,
    });
    return NextResponse.json({ pages }, { headers });
  } catch (error) {
    logger.error("projects_preview_failed", { error });
    return NextResponse.json({ error: "Failed to load the preview." }, { status: 500 });
  }
}
