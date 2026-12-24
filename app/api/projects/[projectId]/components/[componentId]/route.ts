import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { MAX_COMPONENT_CHARS } from "@/lib/components";
import { deleteProjectComponent } from "@/lib/db/queries/components";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";
import { applyCopyPart } from "@/lib/projectComponents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ projectId: string; componentId: string }>;
}

/** Takes one element of a copy into the component and updates every page. Answers with the pages that changed. */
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
    const { copyHtml, partKey } = parsed.data;
    if (typeof copyHtml !== "string" || typeof partKey !== "string") {
      return NextResponse.json({ error: "Send copyHtml and partKey." }, { status: 400 });
    }
    const saved = await applyCopyPart(
      { projectId, userId: sessionUser.id },
      { componentId, copyHtml, partKey },
    );
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 409 });
    const { id, name, html, version, codePath } = saved.component;
    return NextResponse.json({ component: { id, name, html, version, codePath }, pages: saved.pages });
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
