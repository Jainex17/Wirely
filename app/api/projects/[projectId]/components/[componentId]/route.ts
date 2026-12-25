import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { MAX_COMPONENT_CHARS } from "@/lib/components";
import { deleteProjectComponent } from "@/lib/db/queries/components";
import { getOwnedProject } from "@/lib/db/queries/access";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";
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
 * and updates every page. Answers with the version before this one, from which
 * the editor renders the change into its own pages: all of a project's pages can
 * be more than one response holds.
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
    const { id, name, html, version, codePath, history } = saved.component;
    return NextResponse.json({
      component: { id, name, html, version, codePath },
      previous: history[0] ?? null,
      pageCount: saved.pages.length,
      stale: saved.stale,
      unlinked: saved.unlinked,
    });
  } catch (error) {
    logger.error("components_update_failed", { error });
    return NextResponse.json({ error: "Could not update the component." }, { status: 500 });
  }
}

/** Deletes the component, for the project's owner. Its copies keep their markup and stop following it. */
export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId, componentId } = await context.params;
    if (!isUuid(projectId) || !isUuid(componentId) || !(await getOwnedProject(projectId, sessionUser.id))) {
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
