import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { getPageVersion } from "@/lib/db/queries/pageVersions";
import { getProjectPageForUser, updateProjectPageForUser } from "@/lib/db/queries/projects";
import { findGraphicSize } from "@/lib/graphicFrame";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ projectId: string; pageId: string; versionId: string }>;
}

const loadVersion = async (context: RouteContext) => {
  const sessionUser = await getRequestSessionUser();
  if (!sessionUser) {
    return { response: NextResponse.json({ error: "Unauthenticated" }, { status: 401 }) };
  }

  const { projectId, pageId, versionId } = await context.params;
  const page = await getProjectPageForUser({ projectId, pageId, userId: sessionUser.id });
  const version = page && isUuid(versionId) ? await getPageVersion(page.id, versionId) : null;
  if (!page || !version) {
    return { response: NextResponse.json({ error: "Version not found." }, { status: 404 }) };
  }
  return { userId: sessionUser.id, projectId, page, version };
};

/** One version's HTML, for the history preview. */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const loaded = await loadVersion(context);
    if ("response" in loaded) return loaded.response;
    return NextResponse.json(
      { html: loaded.version.htmlContent },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    logger.error("projects_page_version_get_failed", { error });
    return NextResponse.json({ error: "Failed to load the version." }, { status: 500 });
  }
}

/**
 * Restores a version. The page's current HTML is snapshotted first, so a
 * restore shows up in history and can itself be undone.
 */
export async function POST(_request: Request, context: RouteContext) {
  try {
    const loaded = await loadVersion(context);
    if ("response" in loaded) return loaded.response;

    // A version does not hold the page's type, and a graphic's size only fits a
    // graphic. A screen that became one goes back to a screen.
    const { htmlContent } = loaded.version;
    const deviceType = findGraphicSize(htmlContent)
      ? "graphic"
      : loaded.page.deviceType === "graphic"
        ? "desktop"
        : undefined;
    const page = await updateProjectPageForUser({
      projectId: loaded.projectId,
      pageId: loaded.version.pageId,
      userId: loaded.userId,
      htmlContent,
      deviceType,
      forceSnapshot: true,
    });
    if (!page) {
      return NextResponse.json({ error: "Frame not found." }, { status: 404 });
    }
    return NextResponse.json({ html: page.htmlContent, deviceType: page.deviceType });
  } catch (error) {
    logger.error("projects_page_version_restore_failed", { error });
    return NextResponse.json({ error: "Failed to restore the version." }, { status: 500 });
  }
}
