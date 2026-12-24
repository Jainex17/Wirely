import { NextResponse } from "next/server";

import { getRequestSessionUser } from "@/lib/auth/session";
import { listProjectPreviewPages } from "@/lib/db/queries/projects";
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

    const pages = await listProjectPreviewPages({
      projectId,
      userId: sessionUser.id,
      limit: PREVIEW_PAGE_LIMIT,
    });
    // With `v`, the project's last write time, the URL names one version of the
    // project, so the visitor's own browser may keep the answer for good.
    const isVersioned = new URL(request.url).searchParams.has("v");
    return NextResponse.json(
      { pages },
      { headers: { "Cache-Control": isVersioned ? "private, max-age=2592000, immutable" : "no-store" } },
    );
  } catch (error) {
    logger.error("projects_preview_failed", { error });
    return NextResponse.json({ error: "Failed to load the preview." }, { status: 500 });
  }
}
