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
} from "@/lib/components";
import { getDb } from "@/lib/db/client";
import { getDesignTokens, setAgentBaseline } from "@/lib/db/queries/agentState";
import {
  type ComponentRow,
  getProjectComponent,
  insertProjectComponent,
  updateProjectComponent,
} from "@/lib/db/queries/components";
import { finishPageHtml, getProjectPageById } from "@/lib/db/queries/projects";
import { projectPageAgentBaselines, projectPages } from "@/lib/db/schema";

const WRITE_ATTEMPTS = 4;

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

/** Pages written at once. The database pool has five connections. */
const PAGE_WRITERS = 4;

/**
 * Brings every page's copies up to date. Each page is written only if it still
 * holds the HTML the update was made from, so an edit made meanwhile is never
 * lost. Safe to run again after a crash: pages already done are skipped. Like a
 * token change it leaves no page version, since restoring one would bring the
 * copies up to date again.
 */
const updatePagesWithCopies = async (projectId: string) => {
  const db = getDb();
  const [rows, tokens] = await Promise.all([
    db
      .select({
        id: projectPages.id,
        title: projectPages.title,
        htmlContent: projectPages.htmlContent,
        baseline: projectPageAgentBaselines.htmlContent,
      })
      .from(projectPages)
      .leftJoin(projectPageAgentBaselines, eq(projectPageAgentBaselines.pageId, projectPages.id))
      .where(and(eq(projectPages.projectId, projectId), like(projectPages.htmlContent, `%${COMPONENT_ATTRIBUTE}%`)))
      .orderBy(asc(projectPages.sortOrder)),
    getDesignTokens(projectId),
  ]);

  const pages: UpdatedPage[] = [];
  const pending: string[] = [];
  const updatePage = async ({ id, title, htmlContent, baseline }: (typeof rows)[number]) => {
    // The agent's record of what it last wrote moves too, or it would be told
    // the user changed every copy by hand.
    if (baseline) {
      const next = await finishPageHtml(projectId, baseline, tokens);
      if (next !== baseline) await setAgentBaseline(id, next, baseline);
    }
    let current: string | undefined = htmlContent;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      if (current === undefined) return;
      const next = await finishPageHtml(projectId, current, tokens);
      if (next === current) return;
      const [updated] = await db
        .update(projectPages)
        .set({ htmlContent: next, updatedAt: new Date() })
        .where(and(eq(projectPages.id, id), eq(projectPages.htmlContent, current)))
        .returning({ id: projectPages.id, title: projectPages.title, htmlContent: projectPages.htmlContent });
      if (updated) {
        pages.push(updated);
        return;
      }
      current = (await getProjectPageById(id))?.htmlContent;
    }
    pending.push(title);
  };

  const queue = [...rows];
  await Promise.all(
    Array.from({ length: PAGE_WRITERS }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) await updatePage(row);
    }),
  );
  return { pages, pending };
};

/**
 * Creates the component or changes the one with that name. `createOnly` refuses
 * a name that is taken. Callers check ownership.
 */
export const saveProjectComponent = async (
  projectId: string,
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
    const current = await getProjectComponent(projectId, { name });
    if (current && createOnly) return { ok: false, error: `There is already a component named "${current.name}".` };
    if (!current && html === undefined) return { ok: false, error: `There is no component named "${name}" yet. Send its html.` };

    const prepared =
      html === undefined
        ? { ok: true as const, html: current?.html ?? "", removedParts: 0 }
        : prepareComponent(html, current?.html);
    if (!prepared.ok) return prepared;

    const saved = current
      ? await updateProjectComponent(current, { html: prepared.html, codePath })
      : await insertProjectComponent({ projectId, name, html: prepared.html, codePath });
    if (saved === "full") {
      return { ok: false, error: `A project holds up to ${MAX_COMPONENTS_PER_PROJECT} components. Delete one to add another.` };
    }
    if (!saved) continue;
    return {
      ok: true,
      component: saved,
      created: !current,
      removedParts: prepared.removedParts,
      ...(await updatePagesWithCopies(projectId)),
    };
  }
  return { ok: false, error: "The component kept changing while saving. Try again." };
};

/** Takes one element's text and attributes from a copy into the component, and so into every other copy. Callers check ownership. */
export const applyCopyPart = async (
  projectId: string,
  { componentId, copyHtml, partKey }: { componentId: string; copyHtml: string; partKey: string },
): Promise<SaveComponentResult> => {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const current = await getProjectComponent(projectId, { id: componentId });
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
      ...(await updatePagesWithCopies(projectId)),
    };
  }
  return { ok: false, error: "The component kept changing while saving. Try again." };
};
