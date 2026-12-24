/**
 * Saving a component and carrying the change into every page that has a copy.
 * The editor's routes and the MCP tools both go through here.
 */
import { and, asc, eq, like } from "drizzle-orm";
import {
  COMPONENT_ATTRIBUTE,
  COMPONENT_NAME_FORMAT,
  MAX_COMPONENTS_PER_PROJECT,
  prepareComponent,
  pushPart,
  syncComponents,
} from "@/lib/components";
import { getDb } from "@/lib/db/client";
import { getAgentBaseline, setAgentBaseline } from "@/lib/db/queries/agentState";
import {
  type ComponentRow,
  getProjectComponent,
  getReferencedComponents,
  insertProjectComponent,
  updateProjectComponent,
} from "@/lib/db/queries/components";
import { getProjectPageForUser, updateProjectPageForUser } from "@/lib/db/queries/projects";
import { projectPages } from "@/lib/db/schema";
import { PAGE_HTML_MAX_CHARS } from "@/lib/types";

const WRITE_ATTEMPTS = 4;

interface Owner {
  projectId: string;
  userId: string;
}

export interface UpdatedPage {
  id: string;
  title: string;
  htmlContent: string;
}

export type SaveComponentResult =
  | {
      ok: true;
      component: ComponentRow;
      created: boolean;
      /** Pages whose copies changed. */
      pages: UpdatedPage[];
      /** Titles of pages that kept changing while this ran. Their next write updates them. */
      pending: string[];
      /** Elements the component no longer has, whose changes in copies are gone. */
      removedParts: number;
    }
  | { ok: false; error: string };

/**
 * Brings every page's copies up to date. Each page is written only if it still
 * holds the HTML the update was made from, so an edit made meanwhile is never
 * lost. Safe to run again after a crash: pages already done are skipped.
 */
const updatePagesWithCopies = async ({ projectId, userId }: Owner) => {
  const rows = await getDb()
    .select({ id: projectPages.id })
    .from(projectPages)
    .where(and(eq(projectPages.projectId, projectId), like(projectPages.htmlContent, `%${COMPONENT_ATTRIBUTE}%`)))
    .orderBy(asc(projectPages.sortOrder));

  const sync = async (html: string) =>
    syncComponents(html, await getReferencedComponents(projectId, html), PAGE_HTML_MAX_CHARS);

  const pages: UpdatedPage[] = [];
  const pending: string[] = [];
  for (const { id: pageId } of rows) {
    // The agent's record of what it last wrote moves too, or it would be told
    // the user changed every copy by hand. First, so a crash in between leaves
    // the page to do and not a false report.
    const baseline = await getAgentBaseline(pageId);
    if (baseline !== null) {
      const next = await sync(baseline);
      if (next !== baseline) await setAgentBaseline(pageId, next);
    }

    for (let attempt = 1; ; attempt += 1) {
      const page = await getProjectPageForUser({ projectId, pageId, userId });
      if (!page || (await sync(page.htmlContent)) === page.htmlContent) break;
      const updated = await updateProjectPageForUser({
        projectId,
        pageId,
        userId,
        htmlContent: page.htmlContent,
        expectedHtmlContent: page.htmlContent,
      });
      if (updated) {
        pages.push({ id: updated.id, title: updated.title, htmlContent: updated.htmlContent });
        break;
      }
      if (attempt === WRITE_ATTEMPTS) {
        pending.push(page.title);
        break;
      }
    }
  }
  return { pages, pending };
};

/**
 * Creates the component or changes the one with that name. Callers check that
 * the user owns the project. `createOnly` refuses a name that is taken.
 */
export const saveProjectComponent = async (
  owner: Owner,
  {
    name,
    html,
    codePath,
    createOnly = false,
  }: { name: string; html?: string; codePath?: string | null; createOnly?: boolean },
): Promise<SaveComponentResult> => {
  if (!COMPONENT_NAME_FORMAT.test(name)) {
    return {
      ok: false,
      error: "A component name is 1 to 60 letters, digits, spaces, or _ . / - and starts with a letter or digit.",
    };
  }
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const current = await getProjectComponent(owner.projectId, { name });
    if (current && createOnly) return { ok: false, error: `There is already a component named "${current.name}".` };
    if (!current && html === undefined) return { ok: false, error: `There is no component named "${name}" yet. Send its html.` };

    const prepared =
      html === undefined
        ? { ok: true as const, html: current?.html ?? "", removedParts: 0 }
        : prepareComponent(html, current?.html);
    if (!prepared.ok) return prepared;

    const saved = current
      ? await updateProjectComponent(current, { html: prepared.html, codePath })
      : await insertProjectComponent({ projectId: owner.projectId, name, html: prepared.html, codePath });
    if (saved === "full") {
      return { ok: false, error: `A project holds up to ${MAX_COMPONENTS_PER_PROJECT} components. Delete one to add another.` };
    }
    if (!saved) continue;
    return {
      ok: true,
      component: saved,
      created: !current,
      removedParts: prepared.removedParts,
      ...(await updatePagesWithCopies(owner)),
    };
  }
  return { ok: false, error: "The component kept changing while saving. Try again." };
};

/** Takes one element's text and attributes from a copy into the component, and so into every other copy. */
export const applyCopyPart = async (
  owner: Owner,
  { componentId, copyHtml, partKey }: { componentId: string; copyHtml: string; partKey: string },
): Promise<SaveComponentResult> => {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const current = await getProjectComponent(owner.projectId, { id: componentId });
    if (!current) return { ok: false, error: "Component not found." };
    const next = pushPart(current.html, copyHtml, partKey);
    if (next === null) return { ok: false, error: "The component no longer has this element." };
    const prepared = prepareComponent(next, current.html);
    if (!prepared.ok) return prepared;
    const saved = await updateProjectComponent(current, { html: prepared.html });
    if (!saved) continue;
    return {
      ok: true,
      component: saved,
      created: false,
      removedParts: 0,
      ...(await updatePagesWithCopies(owner)),
    };
  }
  return { ok: false, error: "The component kept changing while saving. Try again." };
};
