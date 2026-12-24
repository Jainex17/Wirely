import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { MAX_COMPONENT_CHARS } from "@/lib/components";
import { deleteProjectComponent } from "@/lib/db/queries/components";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";
import { MAX_RESPONSE_HTML_CHARS } from "@/lib/pageChanges";
import { changeProjectComponent, type ComponentChange } from "@/lib/projectPages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ projectId: string; componentId: string }>;
}

const readChange = ({ copyHtml, partKey, restoreVersion }: Record<string, unknown>): ComponentChange | null => {
  if (typeof copyHtml === "string" && typeof partKey === "string") return { copyHtml, partKey };
  return typeof restoreVersion === "number" ? { restoreVersion } : null;
};

/**
 * Takes one element of a copy into the component, or restores a past version,
 * and updates every page. Answers with the pages that changed, or none when they
 * are too large for one response, in which case the editor's poll brings them.
 */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId, componentId } = await context.params;
    if (!isUuid(projectId) || !isUuid(componentId) || !(await getProjectForUser(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Component not found." }, { status: 404 });
    }
    const parsed = await readJsonBodyWithLimit(request, MAX_COMPONENT_CHARS * 6);
    if (!parsed.ok) return parsed.response;
    const change = readChange(parsed.data);
    if (!change) {
      return NextResponse.json({ error: "Send copyHtml and partKey, or restoreVersion." }, { status: 400 });
    }
    const saved = await changeProjectComponent(projectId, componentId, change);
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 409 });
    const { id, name, html, version, codePath } = saved.component;
    const chars = saved.pages.reduce((total, page) => total + page.htmlContent.length, 0);
    return NextResponse.json({
      component: { id, name, html, version, codePath },
      pages: chars > MAX_RESPONSE_HTML_CHARS ? [] : saved.pages.map((page) => ({ id: page.id, htmlContent: page.htmlContent })),
      pageCount: saved.pages.length,
      stale: saved.stale,
      unlinked: saved.unlinked,
    });
  } catch (error) {
    logger.error("components_update_failed", { error });
    return NextResponse.json({ error: "Could not update the component." }, { status: 500 });
  }
}

/** Deletes the component. Its copies keep their markup and stop following it. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId, componentId } = await context.params;
    if (!isUuid(projectId) || !isUuid(componentId) || !(await getProjectForUser(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Component not found." }, { status: 404 });
    }
    if (!(await deleteProjectComponent(projectId, componentId))) {
      return NextResponse.json({ error: "Component not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.error("components_delete_failed", { error });
    return NextResponse.json({ error: "Could not delete the component." }, { status: 500 });
  }
}
