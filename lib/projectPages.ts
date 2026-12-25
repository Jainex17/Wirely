/**
 * Changes that reach every page of a project: a component and the design
 * tokens. The editor's routes and the MCP tools both go through here.
 */
import { and, asc, eq } from "drizzle-orm";
import {
  COMPONENT_NAME_FORMAT,
  listCopies,
  MAX_COMPONENTS_PER_PROJECT,
  prepareComponent,
  pushPart,
  syncComponents,
} from "@/lib/components";
import { getDb } from "@/lib/db/client";
import { setAgentBaseline, storeDesignTokens } from "@/lib/db/queries/agentState";
import {
  type ComponentRow,
  getProjectComponent,
  insertProjectComponent,
  updateProjectComponent,
} from "@/lib/db/queries/components";
import { finishPageHtml, getProjectPageById, touchProjectUpdatedAt } from "@/lib/db/queries/projects";
import { projectPageAgentBaselines, projectPages } from "@/lib/db/schema";
import type { DesignTokens } from "@/lib/designTokens";
import { stampNodeIds } from "@/lib/pageNodes";

const WRITE_ATTEMPTS = 4;

/** Pages written at once. The database pool has five connections. */
const PAGE_WRITERS = 4;

export interface RefreshedPage {
  id: string;
  title: string;
  htmlContent: string;
  /** What the page held when this started. */
  previousHtml: string;
  isChanged: boolean;
}

/**
 * Writes the project's current components and tokens into every page. Each page
 * is written only if it still holds the HTML the update was made from, and each
 * try reads the components and tokens again, so an edit made meanwhile is never
 * lost and two of these at once agree in the end. Safe to run again after a
 * crash: pages already done are skipped. It leaves no page version, since
 * restoring one would bring the page up to date again.
 */
const refreshPages = async (projectId: string): Promise<RefreshedPage[]> => {
  const db = getDb();
  const rows = await db
    .select({
      id: projectPages.id,
      title: projectPages.title,
      htmlContent: projectPages.htmlContent,
      baseline: projectPageAgentBaselines.htmlContent,
    })
    .from(projectPages)
    .leftJoin(projectPageAgentBaselines, eq(projectPageAgentBaselines.pageId, projectPages.id))
    .where(eq(projectPages.projectId, projectId))
    .orderBy(asc(projectPages.sortOrder));

  const refresh = async ({ id, title, htmlContent, baseline }: (typeof rows)[number]): Promise<RefreshedPage> => {
    let current = htmlContent;
    let source = htmlContent;
    let isChanged = false;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      source = current;
      const next = await finishPageHtml(projectId, current);
      if (next === current) break;
      const [updated] = await db
        .update(projectPages)
        .set({ htmlContent: next, updatedAt: new Date() })
        .where(and(eq(projectPages.id, id), eq(projectPages.htmlContent, current)))
        .returning({ id: projectPages.id });
      if (updated) {
        current = next;
        isChanged = true;
        break;
      }
      current = (await getProjectPageById(id))?.htmlContent ?? current;
    }
    // The agent's record of what it last wrote moves too, or it would be told
    // the user made this change by hand. New ids depend on the HTML they are
    // given in, so a record that differs from the page gets its ids first, the
    // ones the editor gave the page when the user touched it.
    if (baseline) {
      const next = baseline === source ? current : await finishPageHtml(projectId, stampNodeIds(baseline));
      if (next !== baseline) await setAgentBaseline(id, next, baseline);
    }
    return { id, title, htmlContent: current, previousHtml: htmlContent, isChanged };
  };

  const pages = new Map<string, RefreshedPage>();
  const queue = [...rows];
  await Promise.all(
    Array.from({ length: PAGE_WRITERS }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) pages.set(row.id, await refresh(row));
    }),
  );
  const refreshed = rows.flatMap((row) => pages.get(row.id) ?? []);
  // Home caches a project's thumbnail by this timestamp, so it moves after the pages.
  if (refreshed.some((page) => page.isChanged)) await touchProjectUpdatedAt(projectId);
  return refreshed;
};

/** Saves the tokens and writes them into every page. Callers check ownership. Returns how many pages changed. */
export const setDesignTokens = async (projectId: string, tokens: DesignTokens) => {
  await storeDesignTokens(projectId, tokens);
  return (await refreshPages(projectId)).filter((page) => page.isChanged).length;
};

export type SaveComponentResult =
  | {
      ok: true;
      component: ComponentRow;
      created: boolean;
      /** Pages the change was written to. */
      pages: RefreshedPage[];
      /** Titles of pages that still hold an older copy: they kept changing, or would pass the size limit. */
      stale: string[];
      /** Titles of pages where a copy came unlinked, since the change left no place for something changed in it. */
      unlinked: string[];
      /** Elements the component no longer has, whose changes in copies are gone. */
      removedParts: number;
    }
  | { ok: false; error: string };

const KEPT_CHANGING = { ok: false, error: "The component kept changing while saving. Try again." } as const;

const FULL = {
  ok: false,
  error: `A project holds up to ${MAX_COMPONENTS_PER_PROJECT} components and 4 MB of them together. Delete one or make one smaller.`,
} as const;

const finishSave = async (component: ComponentRow, created: boolean, removedParts: number) => {
  const pages = await refreshPages(component.projectId);
  const countCopies = (html: string) => listCopies(html).filter((copy) => copy.componentId === component.id).length;
  const isStale = (page: RefreshedPage) =>
    listCopies(page.htmlContent).some(
      (copy) => copy.componentId === component.id && copy.version < component.version,
    );
  return {
    ok: true as const,
    component,
    created,
    pages: pages.filter((page) => page.isChanged),
    stale: pages.filter(isStale).map((page) => page.title),
    unlinked: pages
      .filter((page) => page.isChanged && countCopies(page.htmlContent) < countCopies(page.previousHtml))
      .map((page) => page.title),
    removedParts,
  };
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
    if (saved === "full") return FULL;
    if (saved) return finishSave(saved, !current, prepared.removedParts);
  }
  return KEPT_CHANGING;
};

/** What the editor can do to a component: take one element from a copy, or go back to a past version. */
export type ComponentChange = { copyHtml: string; partKey: string } | { restoreVersion: number };

/** Applies a change to the component, and so to every copy. Callers check ownership. */
export const changeProjectComponent = async (
  projectId: string,
  componentId: string,
  change: ComponentChange,
): Promise<SaveComponentResult> => {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const current = await getProjectComponent(projectId, { id: componentId });
    if (!current) return { ok: false, error: "Component not found." };

    let html: string | null | undefined;
    if ("restoreVersion" in change) {
      html = current.history.find((entry) => entry.version === change.restoreVersion)?.html;
      if (!html) return { ok: false, error: "That version of the component is no longer kept." };
    } else {
      // A copy the editor has not caught up yet is brought up to date first, so
      // only what the user changed in it goes into the component.
      html = pushPart(current.html, syncComponents(change.copyHtml, [current]), change.partKey);
      if (!html) return { ok: false, error: "The component no longer has this element." };
      const prepared = prepareComponent(html, current.html);
      if (!prepared.ok) return prepared;
      html = prepared.html;
    }

    const saved = await updateProjectComponent(current, { html });
    if (saved === "full") return FULL;
    if (saved) return finishSave(saved, false, 0);
  }
  return KEPT_CHANGING;
};
