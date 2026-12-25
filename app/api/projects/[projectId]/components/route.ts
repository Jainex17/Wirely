import { NextResponse } from "next/server";
import { getRequestSessionUser } from "@/lib/auth/session";
import { MAX_COMPONENT_CHARS } from "@/lib/components";
import { getComponentsStamp, listProjectComponents } from "@/lib/db/queries/components";
import { getProjectForUser } from "@/lib/db/queries/projects";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isUuid } from "@/lib/projectComments";
import { saveProjectComponent } from "@/lib/projectPages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteContext {
  params: Promise<{ projectId: string }>;
}

/** The project's components, for the editor's Components folder and inspector. */
export async function GET(_request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId } = await context.params;
    if (!isUuid(projectId) || !(await getProjectForUser(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    // Read first. A change landing in between then leaves a new list under the
    // old stamp, which the editor loads again, and not the other way round.
    const stamp = await getComponentsStamp(projectId);
    return NextResponse.json(
      { components: await listProjectComponents(projectId), stamp },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    // A database without the components migration has no table yet.
    if (isMissingRelationError(error)) return NextResponse.json({ components: [], stamp: "", unavailable: true });
    logger.error("components_list_failed", { error });
    return NextResponse.json({ error: "Could not list components." }, { status: 500 });
  }
}

/** Makes a component from an element the user picked. The editor then links that element to it. */
export async function POST(request: Request, context: RouteContext) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }
    const { projectId } = await context.params;
    if (!isUuid(projectId) || !(await getProjectForUser(projectId, sessionUser.id))) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }
    // Room for multi-byte characters and JSON escapes over the character limit.
    const parsed = await readJsonBodyWithLimit(request, MAX_COMPONENT_CHARS * 6);
    if (!parsed.ok) return parsed.response;
    const { name, html } = parsed.data;
    if (typeof name !== "string" || typeof html !== "string") {
      return NextResponse.json({ error: "Send a name and html." }, { status: 400 });
    }
    const saved = await saveProjectComponent(
      projectId,
      { name: name.trim(), html, createOnly: true },
    );
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 });
    const { id, name: savedName, html: savedHtml, version, codePath } = saved.component;
    return NextResponse.json(
      { component: { id, name: savedName, html: savedHtml, version, codePath } },
      { status: 201 },
    );
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({ error: "Components are not set up on this server yet." }, { status: 503 });
    }
    logger.error("components_create_failed", { error });
    return NextResponse.json({ error: "Could not create the component." }, { status: 500 });
  }
}
