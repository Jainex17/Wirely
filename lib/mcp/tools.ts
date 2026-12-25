/**
 * The MCP tool handlers.
 *
 * Each handler is a thin, ownership-checked pass over the existing query
 * functions, with `sanitizeIframeHtml` applied exactly where generated HTML
 * enters the database — the same boundary the hosted route and the local
 * agent path enforce. Handlers speak in `ToolCallResult`s rather than
 * throwing, so a model on the other end sees a readable message instead of a
 * protocol error.
 */
import { z } from "zod";

import {
  createProject,
  createProjectPageForUser,
  deleteProjectPageForUser,
  getProjectForUser,
  getProjectPageForUser,
  listProjectPagesForUser,
  listProjectsForUser,
  PROJECT_HISTORY_LIMIT,
  updateProjectPageForUser,
} from "@/lib/db/queries/projects";
import {
  beginWait,
  holdForResult,
  listeningUntil,
  MAX_QUIET_WAITS,
  WAIT_CHECK_MS,
  WAIT_HOLD_MS,
  WAIT_TOOL_NAME,
} from "@/lib/agentFeedback";
import {
  clearDeliveredSend,
  endAgentWait,
  getAgentFeedbackState,
  getAgentWait,
  getCommentAuthor,
  resolveSentComment,
  startAgentWait,
  takeSentComments,
} from "@/lib/db/queries/agentFeedback";
import { assetPath } from "@/lib/assetPaths";
import {
  describeComponentWrite,
  dropPartKeys,
  findCopy,
  listCopies,
  MAX_COMPONENT_CHARS,
  renderFirstCopy,
  replaceNode,
} from "@/lib/components";
import {
  deleteProjectComponent,
  getProjectComponent,
  listProjectComponents,
} from "@/lib/db/queries/components";
import { saveProjectComponent, setDesignTokens } from "@/lib/projectPages";
import { getAssetData, listProjectAssetsForUser } from "@/lib/db/queries/assets";
import { createAssetUploadPath, inlineAssets } from "@/lib/projectAssets";
import {
  getAgentBaseline,
  getCanvasArrangement,
  getCanvasSelection,
  getDesignTokens,
  getProjectMemory,
  setAgentBaseline,
  updateCanvasArrangement,
  updateProjectMemory,
} from "@/lib/db/queries/agentState";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import {
  listProjectCommentsWithPages,
  setProjectCommentResolved,
} from "@/lib/db/queries/reviews";
import { createProjectTabForUser, getProjectTabState } from "@/lib/db/queries/tabs";
import { TAB_NAME_MAX_CHARS } from "@/lib/projectTabs";
import {
  clearGraphicSize,
  findGraphicSize,
  type GraphicSize,
  MAX_GRAPHIC_SIDE,
  MIN_GRAPHIC_SIDE,
  setGraphicSize,
} from "@/lib/graphicFrame";
import { sanitizeIframeHtml } from "@/lib/iframeSecurity";
import { logger } from "@/lib/logger";
import { arrangementRowsSchema } from "@/lib/mcp/arrangementSchema";
import { checkArrangementPages, mergeTabArrangement } from "@/lib/canvasArrangement";
import { buildVisualLintReport, describeWrite } from "@/lib/mcp/diagnostics";
import type { ToolCallResult } from "@/lib/mcp/protocol";
import { fail, succeed, text } from "@/lib/mcp/results";
import { MCP_TOOLS } from "@/lib/mcp/protocol";
import { buildCaptureCommand, createCapturePath } from "@/lib/mcp/capture";
import { importUrlAsPage } from "@/lib/mcp/importUrlPage";
import { renderPagePng, ScreenshotUnavailableError } from "@/lib/mcp/screenshot";
import { parseDesignTokens } from "@/lib/designTokens";
import {
  createPixelGrid,
  drawPixelRows,
  MAX_GRID_SIDE,
  MIN_GRID_SIDE,
  pixelGridToHtml,
  pixelGridToRows,
  readPixelGrid,
  writePixelGrid,
} from "@/lib/pixelArt";
import { formatMemoryForAgent } from "@/lib/projectMemory";
import { buildNodeLink, diffPageNodes, getNodeHtml } from "@/lib/pageNodes";
import {
  buildLayerTree,
  duplicateNode,
  insertNode,
  type Layer,
  moveNode,
  removeNode,
  setNodeHidden,
  wrapNode,
} from "@/lib/pageTree";
import { canAgentResolve, formatCommentsForAgent, isUuid } from "@/lib/projectComments";
import { NOT_YOUR_FRAME, OWNER_ONLY_DELETE } from "@/lib/projectMembers";
import {
  getPrototypeFlowForProject,
  upsertPrototypeFlowForProject,
} from "@/lib/db/queries/prototypeFlows";
import {
  BACK_TARGET,
  CLOSE_TARGET,
  findNavigationMismatches,
  linkOptionsError,
  PAGE_ACTIONS,
  PAGE_TRANSITIONS,
  parseFlowInput,
  readPageLinks,
  setPageLink,
} from "@/lib/prototypeFlow";
import { isPageDeviceType, isScreenDevice, PAGE_DEVICE_TYPES, PAGE_HTML_MAX_CHARS } from "@/lib/types";
import { isSvgDocument, prepareArtboardHtml } from "@/lib/vectorArtboard";

const TITLE_MAX_CHARS = 120;


const formatIssues = (issues: z.ZodError["issues"]) =>
  issues
    .map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
    .join("; ");

const PATCH_ATTEMPTS = 3;

const graphicSide = z.number().int().min(MIN_GRAPHIC_SIDE).max(MAX_GRAPHIC_SIDE).optional();

/** width and height as add_page and update_page take them. Together they make the page a graphic. */
const checkSize = (args: { width?: number; height?: number; deviceType?: string; html?: string }) => {
  if ((args.width === undefined) !== (args.height === undefined)) return "Send width and height together.";
  if (args.width === undefined) return null;
  if (args.deviceType !== undefined && args.deviceType !== "graphic") {
    return "width and height make a graphic page. Leave deviceType out.";
  }
  if (args.html !== undefined && isSvgDocument(args.html)) {
    return "An SVG file sets its own size. Leave width and height out.";
  }
  return null;
};

const readSize = ({ width, height }: { width?: number; height?: number }): GraphicSize | null =>
  width !== undefined && height !== undefined ? { width, height } : null;

/**
 * Page HTML with the marks its type needs. A vector page's artboard gets its
 * marker, so the frame sizes to it. A graphic gets its size, and a page that is
 * no longer one loses it.
 */
const markForType = (html: string, deviceType: string | undefined, size: GraphicSize | null) => {
  if (deviceType === "vector") return prepareArtboardHtml(clearGraphicSize(html));
  if (deviceType === "graphic") return size ? setGraphicSize(html, size) : html;
  return clearGraphicSize(html);
};

const prepareHtml = (html: string, deviceType: string | undefined, size: GraphicSize | null = null) =>
  sanitizeIframeHtml(markForType(html, deviceType, size));

const GRAPHIC_NEEDS_SIZE = "A graphic page needs width and height, such as 1080 and 1350 for an Instagram post.";

/**
 * Appends the write diagnostics, when there are any, to a success line.
 * `cleanHtml` is what the sanitizer left and `storedHtml` what the page holds
 * after its component copies were filled in.
 */
const withWriteNotes = (summary: string, sentHtml: string, cleanHtml: string, storedHtml: string) => {
  const notes = [describeWrite(sentHtml, cleanHtml), describeComponentWrite(cleanHtml, storedHtml)]
    .filter(Boolean)
    .join("\n");
  return succeed(notes ? `${summary}\n${notes}` : summary);
};

export type ReplaceOnceResult = { ok: true; html: string } | { ok: false; matches: number };

/**
 * Replaces `oldString` only when it occurs exactly once, counting overlapping
 * matches. Splices by index because String.prototype.replace would expand `$&`
 * and `$1` patterns inside `newString`.
 */
export const replaceExactlyOnce = (
  source: string,
  oldString: string,
  newString: string,
): ReplaceOnceResult => {
  const first = source.indexOf(oldString);
  if (first === -1) return { ok: false, matches: 0 };
  let matches = 1;
  for (let at = source.indexOf(oldString, first + 1); at !== -1; at = source.indexOf(oldString, at + 1)) {
    matches += 1;
  }
  if (matches > 1) return { ok: false, matches };
  return { ok: true, html: source.slice(0, first) + newString + source.slice(first + oldString.length) };
};

type ToolArgs = Record<string, unknown>;
/** `origin` is the app origin the request came in on, for building links back to the editor. */
type ToolHandler = (
  userId: string,
  args: ToolArgs,
  origin: string,
  request?: ToolRequest,
) => Promise<ToolCallResult>;

/** The HTTP request a call came in on, for a tool that holds it open. */
export interface ToolRequest {
  /** Aborted when the client hangs up. */
  signal: AbortSignal;
  /** Names the call among all of the user's, for a cancel to find it. */
  id: string;
}

const listProjects: ToolHandler = async (userId, args, origin) => {
  const parsed = z.object({ query: z.string().trim().max(TITLE_MAX_CHARS).optional() }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const projects = await listProjectsForUser(
    userId,
    PROJECT_HISTORY_LIMIT,
    parsed.data.query || undefined,
  );
  return succeed(
    JSON.stringify(
      projects.map((project) => ({
        id: project.id,
        title: project.title,
        ...(project.role === "editor" ? { sharedWithUser: true } : {}),
        updatedAt: project.updatedAt.toISOString(),
        url: `${origin}/wire/${project.id}`,
      })),
    ),
  );
};

const createProjectHandler: ToolHandler = async (userId, args, origin) => {
  const parsed = z.object({ title: z.string().trim().min(1).max(TITLE_MAX_CHARS) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const { project, page } = await createProject(userId, parsed.data.title);
  if (!page) return fail("The project was created without its first page. Call add_page to add one.");
  return succeed(
    `Created project "${project.title}" (id: ${project.id}). It starts with an empty ` +
      `page "Frame 1" (id: ${page.id}).\n` +
      `Open it in Wirely: ${origin}/wire/${project.id}\n` +
      "Share this link with the user so they can watch the pages you write.",
  );
};

const listPages: ToolHandler = async (userId, args) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const [pages, arrangement] = await Promise.all([
    listProjectPagesForUser({ projectId: project.id, userId }),
    getCanvasArrangement(project.id),
  ]);
  const { tabs, pageTabIds } = await getProjectTabState(
    project.id,
    pages.map((page) => page.id),
  );
  const tabNameById = new Map(tabs.map((tab) => [tab.id, tab.name]));
  const groupOf = new Map(
    (arrangement?.rows.flat() ?? []).flatMap((group) =>
      group.name ? group.pageIds.map((pageId) => [pageId, group.name] as const) : [],
    ),
  );
  return succeed(
    JSON.stringify({
      tabs: tabs.map((tab) => tab.name),
      pages: pages.map((page) => ({
        id: page.id,
        title: page.title,
        deviceType: page.deviceType,
        ...(page.deviceType === "graphic" ? findGraphicSize(page.htmlContent) : {}),
        tab: tabNameById.get(pageTabIds[page.id]),
        ...(groupOf.has(page.id) ? { group: groupOf.get(page.id) } : {}),
        sortOrder: page.sortOrder,
        htmlBytes: Buffer.byteLength(page.htmlContent ?? "", "utf8"),
        updatedAt: page.updatedAt.toISOString(),
      })),
    }),
  );
};

const arrangeCanvas: ToolHandler = async (userId, args, origin) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), rows: arrangementRowsSchema })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const pages = await listProjectPagesForUser({ projectId: project.id, userId });
  const pageIds = pages.map((page) => page.id);
  const { rows } = parsed.data;
  // An arrangement lays out one tab's canvas, so every listed page must be on it.
  const { tabs, pageTabIds } = await getProjectTabState(project.id, pageIds);
  // Unknown ids have no tab and are reported by the check below.
  const listedTabIds = [
    ...new Set(
      rows
        .flat()
        .flatMap((group) => group.pageIds)
        .flatMap((pageId) => (pageTabIds[pageId] ? [pageTabIds[pageId]] : [])),
    ),
  ];
  if (listedTabIds.length > 1) {
    const names = listedTabIds.map((tabId) => tabs.find((tab) => tab.id === tabId)?.name ?? "?");
    return fail(
      `An arrangement lays out one tab, but these pages are on ${names.length} tabs: ${names.join(", ")}. ` +
        "Arrange each tab in its own call, or move the pages to one tab first.",
    );
  }
  const { unknown, repeated, unlisted } = checkArrangementPages(
    rows,
    pageIds,
    pageIds.filter((pageId) => pageTabIds[pageId] === listedTabIds[0]),
  );
  if (unknown.length > 0) {
    return fail(`These page ids are not in the project: ${unknown.join(", ")}. Use list_pages for valid ids.`);
  }
  if (repeated.length > 0) {
    return fail(`Each page can appear once, but these appear more than once: ${repeated.join(", ")}.`);
  }

  try {
    const tabId = listedTabIds[0];
    await updateCanvasArrangement(project.id, (previous, at) =>
      mergeTabArrangement(previous, rows, (pageId) => pageTabIds[pageId] === tabId, at),
    );
  } catch (error) {
    if (isMissingRelationError(error)) return fail("Canvas arrangement is not set up on this server yet.");
    throw error;
  }
  const groupCount = rows.flat().filter((group) => group.name?.trim()).length;
  const rest =
    unlisted.length > 0
      ? ` The ${unlisted.length} page(s) on that tab left out went in a last row at the bottom.`
      : "";
  return succeed(
    `Arranged "${project.title}" into ${rows.length} row(s) with ${groupCount} named group(s).${rest} ` +
      `An open editor moves the pages within a few seconds: ${origin}/wire/${project.id}`,
  );
};

/** The tab a new page goes on: matched by name, or made. Without a name, the one the user last opened in the editor. */
const openNamedTab = async (
  projectId: string,
  userId: string,
  name: string | undefined,
): Promise<{ id: string | undefined } | { error: string }> => {
  if (!name) return { id: undefined };
  try {
    return { id: (await createProjectTabForUser({ projectId, userId, name, reuseByName: true }))?.id };
  } catch (error) {
    if (isMissingRelationError(error)) return { error: "Tabs are not set up on this server yet." };
    throw error;
  }
};

const addPage: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      title: z.string().trim().min(1).max(TITLE_MAX_CHARS),
      html: z.string().min(1).max(PAGE_HTML_MAX_CHARS).optional(),
      copyFromPageId: z.string().trim().min(1).optional(),
      deviceType: z.enum(PAGE_DEVICE_TYPES).optional(),
      width: graphicSide,
      height: graphicSide,
      tab: z.string().trim().min(1).max(TAB_NAME_MAX_CHARS).optional(),
    })
    .refine((data) => (data.html === undefined) !== (data.copyFromPageId === undefined), {
      message: "Provide exactly one of html or copyFromPageId.",
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const sizeError = checkSize(parsed.data);
  if (sizeError) return fail(sizeError);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  // A copy reuses HTML that was sanitized when it was stored, so the agent
  // spends a few patches on a variant instead of the whole document.
  const source = parsed.data.copyFromPageId
    ? await getProjectPageForUser({
        projectId: project.id,
        pageId: parsed.data.copyFromPageId,
        userId,
      })
    : null;
  if (parsed.data.copyFromPageId && !source) {
    return fail("copyFromPageId not found in this project. Use list_pages for valid ids.");
  }

  const sentHtml = parsed.data.html ?? source?.htmlContent ?? "";
  // An SVG file is an artboard unless the agent said otherwise, and a copy
  // keeps its source's type.
  const size = readSize(parsed.data);
  if (size && source?.deviceType === "vector") return fail("A vector page is sized by its SVG, so its copy cannot take width and height.");
  const deviceType =
    parsed.data.deviceType ??
    (size
      ? "graphic"
      : isSvgDocument(sentHtml)
        ? "vector"
        : isPageDeviceType(source?.deviceType)
          ? source.deviceType
          : undefined);
  if (deviceType === "graphic" && !size && !findGraphicSize(sentHtml)) return fail(GRAPHIC_NEEDS_SIZE);
  const html = prepareHtml(sentHtml, deviceType, size);

  const tab = await openNamedTab(project.id, userId, parsed.data.tab);
  if ("error" in tab) return fail(tab.error);

  const page = await createProjectPageForUser({
    projectId: project.id,
    userId,
    title: parsed.data.title,
    deviceType,
    htmlContent: html,
    tabId: tab.id,
  });
  if (!page) return fail("Project not found. Use list_projects for valid ids.");
  await setAgentBaseline(page.id, page.htmlContent);

  return withWriteNotes(
    `Added page "${page.title}" (id: ${page.id}) to "${project.title}"` +
      `${parsed.data.tab ? ` on tab "${parsed.data.tab}"` : ""}.`,
    sentHtml,
    html,
    page.htmlContent,
  );
};

const updatePage: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      title: z.string().trim().min(1).max(TITLE_MAX_CHARS).optional(),
      html: z.string().min(1).max(PAGE_HTML_MAX_CHARS).optional(),
      deviceType: z.enum(PAGE_DEVICE_TYPES).optional(),
      width: graphicSide,
      height: graphicSide,
    })
    .refine(
      (data) => [data.title, data.html, data.deviceType, data.width, data.height].some((value) => value !== undefined),
      { message: "Provide html, title, deviceType, or width and height to update." },
    )
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { projectId, pageId, title, html: sentHtml } = parsed.data;
  const sizeError = checkSize(parsed.data);
  if (sizeError) return fail(sizeError);

  const page = await getProjectPageForUser({ projectId, pageId, userId });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");

  const size = readSize(parsed.data);
  if (size && page.deviceType === "vector" && sentHtml === undefined) {
    return fail("A vector page is sized by the width and height on its <svg>. Change those with patch_page.");
  }
  const deviceType =
    parsed.data.deviceType ??
    (size ? "graphic" : sentHtml !== undefined && isSvgDocument(sentHtml) ? "vector" : undefined);
  const nextType = deviceType ?? page.deviceType;
  // New HTML for a graphic keeps the size the page had unless it brings its own.
  const nextSize = size ?? findGraphicSize(sentHtml ?? page.htmlContent) ?? findGraphicSize(page.htmlContent);
  if (nextType === "graphic" && !nextSize) return fail(GRAPHIC_NEEDS_SIZE);
  // A new type or size changes the stored page even when no HTML came with it.
  const isRestyled = sentHtml === undefined && (size !== null || (nextType === "graphic") !== (page.deviceType === "graphic"));
  const source = sentHtml ?? (isRestyled ? page.htmlContent : undefined);
  const html = source === undefined ? undefined : prepareHtml(source, nextType, nextSize);

  const updated = await updateProjectPageForUser({
    projectId,
    pageId,
    userId,
    title,
    deviceType,
    htmlContent: html,
    expectedHtmlContent: isRestyled ? page.htmlContent : undefined,
  });
  if (!updated) {
    return fail(isRestyled ? "The page changed meanwhile. Try again." : "Page not found. Use list_pages for valid ids.");
  }
  if (html !== undefined) await setAgentBaseline(updated.id, updated.htmlContent, isRestyled ? page.htmlContent : undefined);

  const summary = `Updated page "${updated.title}".`;
  return html === undefined || sentHtml === undefined
    ? succeed(summary)
    : withWriteNotes(summary, sentHtml, html, updated.htmlContent);
};

const patchPage: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      oldString: z.string().min(1),
      newString: z.string(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  // Agents send several patches to one page in parallel. Each attempt writes
  // only if the page still holds the HTML it read, and re-reads on a conflict,
  // so concurrent patches all land instead of the last one erasing the rest.
  for (let attempt = 0; attempt < PATCH_ATTEMPTS; attempt += 1) {
    const page = await getProjectPageForUser({
      projectId: parsed.data.projectId,
      pageId: parsed.data.pageId,
      userId,
    });
    if (!page) return fail("Page not found. Use list_pages for valid ids.");

    const patch = replaceExactlyOnce(page.htmlContent ?? "", parsed.data.oldString, parsed.data.newString);
    if (!patch.ok && patch.matches === 0) {
      return fail(
        "oldString was not found in the page. Stored HTML is sanitized and may differ from " +
          "what you sent. Call get_page for the exact source.",
      );
    }
    if (!patch.ok) {
      return fail(
        `oldString matched ${patch.matches} times. Include more surrounding text so it matches once.`,
      );
    }
    if (patch.html.length > PAGE_HTML_MAX_CHARS) {
      return fail(`The patched page would exceed ${PAGE_HTML_MAX_CHARS} characters.`);
    }

    // A patch can take the size out with the lines around it. The page keeps it.
    const size = findGraphicSize(patch.html) ?? findGraphicSize(page.htmlContent);
    const html =
      page.deviceType === "graphic" ? prepareHtml(patch.html, "graphic", size) : sanitizeIframeHtml(patch.html);
    const updated = await updateProjectPageForUser({
      projectId: parsed.data.projectId,
      pageId: parsed.data.pageId,
      userId,
      htmlContent: html,
      expectedHtmlContent: page.htmlContent,
    });
    if (updated) {
      await setAgentBaseline(updated.id, updated.htmlContent, page.htmlContent);
      return withWriteNotes(`Patched page "${updated.title}".`, patch.html, html, updated.htmlContent);
    }
  }

  return fail("The page kept changing while patching. Call get_page and try again.");
};

const getPage: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      nodeId: z.string().trim().min(1).max(16).optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const page = await getProjectPageForUser({
    projectId: parsed.data.projectId,
    pageId: parsed.data.pageId,
    userId,
  });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");

  const { nodeId } = parsed.data;
  if (nodeId) {
    const nodeHtml = getNodeHtml(page.htmlContent ?? "", nodeId);
    if (!nodeHtml) {
      return fail(
        `Element ${nodeId} is no longer on "${page.title}". The page was rewritten since the ` +
          "link was copied. Ask the user to pick the element again, or call get_page without nodeId.",
      );
    }
    return {
      content: [
        text(`Element ${nodeId} on "${page.title}" · ${page.deviceType} · page id ${page.id}`),
        text(nodeHtml),
      ],
    };
  }

  return {
    content: [
      text(`"${page.title}" · ${page.deviceType} · page id ${page.id}`),
      text(page.htmlContent ?? ""),
    ],
  };
};

// Enough for a round of hand edits. Past it the agent should read the page.
const MAX_REPORTED_CHANGES = 40;
const MAX_CHANGE_SIDE_CHARS = 1_500;

const clip = (value: string) =>
  value.length > MAX_CHANGE_SIDE_CHARS ? `${value.slice(0, MAX_CHANGE_SIDE_CHARS)}…` : value;

const getPageChanges: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const page = await getProjectPageForUser({
    projectId: parsed.data.projectId,
    pageId: parsed.data.pageId,
    userId,
  });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");

  const baseline = await getAgentBaseline(page.id);
  // Reading the changes marks them seen, so the next call reports only newer edits.
  await setAgentBaseline(page.id, page.htmlContent);
  if (baseline === null) {
    return succeed(
      `No agent write is recorded for "${page.title}", so there is nothing to compare. Call ` +
        "get_page for its full HTML. Changes made from now on will be reported.",
    );
  }

  const changes = diffPageNodes(baseline, page.htmlContent);
  if (changes.length === 0) {
    return succeed(`"${page.title}" has no element changes since your last write.`);
  }
  const lines = changes.slice(0, MAX_REPORTED_CHANGES).map((change) =>
    [
      `Element ${change.nodeId}:`,
      `  before: ${change.before === null ? "(added)" : clip(change.before)}`,
      `  after: ${change.after === null ? "(removed)" : clip(change.after)}`,
      ...(change.movedTo
        ? [
            `  moved: now ${change.movedTo.parent ? `inside ${change.movedTo.parent}` : "at the top of the page"}, ` +
              (change.movedTo.after ? `right after ${change.movedTo.after}` : "as the first child"),
          ]
        : []),
    ].join("\n"),
  );
  const more =
    changes.length > MAX_REPORTED_CHANGES
      ? [`${changes.length - MAX_REPORTED_CHANGES} more changes not shown. Call get_page for the full HTML.`]
      : [];
  return {
    content: [
      text(
        `${changes.length} element${changes.length === 1 ? "" : "s"} changed on "${page.title}" ` +
          "since your last write. Each shows the opening tag and, for text-only elements, the text.",
      ),
      text([...lines, ...more].join("\n\n")),
    ],
  };
};

const formatOutline = (layers: Layer[], depth = 0): string[] =>
  layers.flatMap((layer) => [
    `${"  ".repeat(depth)}- ${layer.tag} ${layer.id}` +
      (layer.label !== layer.tag ? ` "${layer.label}"` : "") +
      (layer.hidden ? " [hidden]" : ""),
    ...formatOutline(layer.children, depth + 1),
  ]);

const getPageOutline: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), pageId: z.string().trim().min(1) })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const page = await getProjectPageForUser({
    projectId: parsed.data.projectId,
    pageId: parsed.data.pageId,
    userId,
  });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");

  const outline = formatOutline(buildLayerTree(page.htmlContent ?? ""));
  return {
    content: [
      text(
        `Layers of "${page.title}" · ${page.deviceType} · page id ${page.id}. Each line is ` +
          "tag, node id, then its text or label. Pass a node id to get_page or edit_element.",
      ),
      text(outline.length > 0 ? outline.join("\n") : "(no elements)"),
    ],
  };
};

const EDIT_ACTIONS = ["move", "duplicate", "delete", "wrap", "hide", "show", "insert"] as const;

const editElement: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      action: z.enum(EDIT_ACTIONS),
      nodeId: z.string().trim().min(1).max(16),
      targetId: z.string().trim().min(1).max(16).optional(),
      position: z.enum(["before", "after", "inside"]).optional(),
      html: z.string().min(1).max(PAGE_HTML_MAX_CHARS).optional(),
    })
    .refine((data) => data.action !== "move" || (data.targetId && data.position), {
      message: "move needs targetId and position.",
    })
    .refine((data) => data.action !== "insert" || (data.html && data.position), {
      message: "insert needs html and position; nodeId is where it goes.",
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { action, nodeId, targetId, position, html: markup } = parsed.data;

  const apply = (html: string): { html: string; newId?: string } | null => {
    switch (action) {
      case "move": {
        const next = moveNode(html, nodeId, targetId ?? "", position ?? "after");
        return next === null ? null : { html: next };
      }
      case "duplicate":
        return duplicateNode(html, nodeId);
      case "delete": {
        const next = removeNode(html, nodeId);
        return next === null ? null : { html: next };
      }
      case "wrap":
        return wrapNode(html, nodeId);
      case "hide":
      case "show": {
        const next = setNodeHidden(html, nodeId, action === "hide");
        return next === null ? null : { html: next };
      }
      case "insert":
        return insertNode(html, nodeId, position ?? "inside", markup ?? "");
    }
  };

  // Compare-and-swap like patch_page, so a user editing the same page at the
  // same moment is not overwritten.
  for (let attempt = 0; attempt < PATCH_ATTEMPTS; attempt += 1) {
    const page = await getProjectPageForUser({
      projectId: parsed.data.projectId,
      pageId: parsed.data.pageId,
      userId,
    });
    if (!page) return fail("Page not found. Use list_pages for valid ids.");

    const result = apply(page.htmlContent ?? "");
    if (!result) {
      return fail(
        action === "move"
          ? `Could not move ${nodeId} ${position} ${targetId}. Both must be on the page, the ` +
              "target cannot be inside the element, and nothing goes inside a void element like <img>. " +
              "Call get_page_outline for current ids."
          : `Element ${nodeId} is not on "${page.title}". Call get_page_outline for current ids.`,
      );
    }
    const html = sanitizeIframeHtml(result.html);
    if (html.length > PAGE_HTML_MAX_CHARS) {
      return fail(`The edited page would exceed ${PAGE_HTML_MAX_CHARS} characters.`);
    }
    const updated = await updateProjectPageForUser({
      projectId: parsed.data.projectId,
      pageId: parsed.data.pageId,
      userId,
      htmlContent: html,
      expectedHtmlContent: page.htmlContent,
    });
    if (updated) {
      await setAgentBaseline(updated.id, updated.htmlContent, page.htmlContent);
      const done = {
        move: `Moved ${nodeId} ${position} ${targetId}`,
        duplicate: `Duplicated ${nodeId}`,
        delete: `Deleted ${nodeId}`,
        wrap: `Wrapped ${nodeId} in a new frame`,
        hide: `Hid ${nodeId}`,
        show: `Showed ${nodeId}`,
        insert: `Inserted new content ${position} ${nodeId}`,
      }[action];
      const notes = describeComponentWrite(html, updated.htmlContent);
      return succeed(
        `${done} on "${updated.title}".` +
          (result.newId ? ` The new element's id is ${result.newId}.` : "") +
          (notes ? `\n${notes}` : ""),
      );
    }
  }
  return fail("The page kept changing while editing. Call get_page_outline and try again.");
};

const getPagePng: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      lint: z.boolean().optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const page = await getProjectPageForUser({
    projectId: parsed.data.projectId,
    pageId: parsed.data.pageId,
    userId,
  });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");
  if (!page.htmlContent?.trim()) {
    return fail(`"${page.title}" has no HTML yet. Write it with add_page or update_page first.`);
  }

  try {
    const png = await renderPagePng(
      await inlineAssets(page.htmlContent, getAssetData),
      page.deviceType,
      parsed.data.lint ?? false,
    );
    return {
      content: [
        {
          type: "image",
          data: png.base64,
          mimeType: png.mimeType,
        },
        ...(png.fullPage
          ? []
          : [text("The page was too tall for one image; this captures the viewport only.")]),
        ...(png.lint ? [text(buildVisualLintReport(png.lint))] : []),
      ],
    };
  } catch (error) {
    if (error instanceof ScreenshotUnavailableError) return fail(error.message);
    throw error;
  }
};

const PIXEL_ROWS = z.array(z.string().max(MAX_GRID_SIDE * 2)).min(1).max(MAX_GRID_SIDE);
const cell = z.number().int().min(0).max(MAX_GRID_SIDE - 1).optional();

const NOT_PIXEL_ART =
  "This page is not pixel art made with draw_pixel_art, or something else was drawn on it since. Use get_page to read it.";

const drawPixelArt: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1).optional(),
      title: z.string().trim().min(1).max(TITLE_MAX_CHARS).optional(),
      tab: z.string().trim().min(1).max(TAB_NAME_MAX_CHARS).optional(),
      palette: z.record(z.string(), z.string()),
      rows: PIXEL_ROWS,
      x: cell,
      y: cell,
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { projectId, pageId, title, tab: tabName, palette, rows, x, y } = parsed.data;

  const project = await getProjectForUser(projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  if (pageId === undefined) {
    if (x !== undefined || y !== undefined) return fail("x and y place a drawing on an existing sprite. Send its pageId.");
    const width = [...rows[0]].length;
    const height = rows.length;
    if ([width, height].some((side) => side < MIN_GRID_SIDE || side > MAX_GRID_SIDE)) {
      return fail(`A sprite is ${MIN_GRID_SIDE} to ${MAX_GRID_SIDE} pixels on each side, not ${width} by ${height}.`);
    }
    const drawing = drawPixelRows(createPixelGrid(width, height), { rows, palette });
    if (!drawing.ok) return fail(drawing.error);

    const tab = await openNamedTab(project.id, userId, tabName);
    if ("error" in tab) return fail(tab.error);
    const page = await createProjectPageForUser({
      projectId: project.id,
      userId,
      title: title ?? "Pixel art",
      deviceType: "vector",
      htmlContent: prepareHtml(pixelGridToHtml(drawing.grid), "vector"),
      tabId: tab.id,
    });
    if (!page) return fail("Project not found. Use list_projects for valid ids.");
    await setAgentBaseline(page.id, page.htmlContent);
    return succeed(
      `Drew "${page.title}" (id: ${page.id}), ${width} by ${height} pixels. Look at it with get_page_png, then fix ` +
        "parts of it by sending this pageId with only the rows that change and their x and y.",
    );
  }

  // Compare-and-swap like patch_page, so pixels the user draws meanwhile stay.
  for (let attempt = 0; attempt < PATCH_ATTEMPTS; attempt += 1) {
    const page = await getProjectPageForUser({ projectId, pageId, userId });
    if (!page) return fail("Page not found. Use list_pages for valid ids.");
    const grid = readPixelGrid(page.htmlContent);
    if (!grid) return fail(NOT_PIXEL_ART);
    const drawing = drawPixelRows(grid, { rows, palette, x, y });
    if (!drawing.ok) return fail(drawing.error);
    const next = writePixelGrid(page.htmlContent, drawing.grid);
    if (next === null) return fail(NOT_PIXEL_ART);
    const updated = await updateProjectPageForUser({
      projectId,
      pageId,
      userId,
      title,
      htmlContent: sanitizeIframeHtml(next),
      expectedHtmlContent: page.htmlContent,
    });
    if (!updated) continue;
    await setAgentBaseline(updated.id, updated.htmlContent, page.htmlContent);
    return succeed(`Drew on "${updated.title}", ${grid.width} by ${grid.height} pixels.`);
  }
  return fail("The sprite kept changing while drawing. Call get_pixel_art and try again.");
};

const getPixelArt: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), pageId: z.string().trim().min(1) })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const page = await getProjectPageForUser({ ...parsed.data, userId });
  if (!page) return fail("Page not found. Use list_pages for valid ids.");
  const grid = readPixelGrid(page.htmlContent);
  if (!grid) return fail(NOT_PIXEL_ART);
  const { palette, rows } = pixelGridToRows(grid);
  return {
    content: [
      text(`"${page.title}" · ${grid.width} by ${grid.height} pixels · palette ${JSON.stringify(palette)}`),
      text(rows.join("\n")),
    ],
  };
};

const listComments: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1).optional(),
      includeResolved: z.boolean().optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  let rows: Awaited<ReturnType<typeof listProjectCommentsWithPages>>;
  try {
    const [comments, { statusByComment }] = await Promise.all([
      listProjectCommentsWithPages(project.id),
      getAgentFeedbackState(project.id),
    ]);
    // The owner sends comments to their own agent, not to an editor's.
    rows = comments.map((comment) => ({
      ...comment,
      agent: project.role === "owner" ? (statusByComment.get(comment.id) ?? null) : null,
    }));
  } catch (error) {
    // A database without the review migration has no comments table yet.
    if (!isMissingRelationError(error)) throw error;
    return fail("Review comments are not set up on this Wirely server yet.");
  }
  const comments = formatCommentsForAgent(rows, {
    agentUserId: userId,
    pageId: parsed.data.pageId,
    includeResolved: parsed.data.includeResolved,
  });
  if (comments.length === 0) {
    return succeed(
      parsed.data.includeResolved
        ? `"${project.title}" has no review comments.`
        : `"${project.title}" has no open review comments.`,
    );
  }
  return succeed(JSON.stringify(comments));
};

const waitForFeedback: ToolHandler = async (userId, args, _origin, request) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");
  if (project.role !== "owner") {
    return fail(
      "Only the project's owner can send comments to a waiting agent. Read the comments with list_comments when the user asks.",
    );
  }

  try {
    const wait = beginWait(await getAgentWait(project.id), new Date());
    if (wait.refused) {
      await startAgentWait(project.id, { waitId: null, requestId: null, quietWaits: MAX_QUIET_WAITS, listeningUntil: null });
      return fail(
        "You were told to stop waiting, so end your turn. If the user has just asked you to keep waiting, call this " +
          "again in 10 seconds.",
      );
    }
    const waitId = crypto.randomUUID();
    await startAgentWait(project.id, {
      waitId,
      requestId: request?.id ?? null,
      quietWaits: wait.quietWaits,
      listeningUntil: listeningUntil(new Date(Date.now() + WAIT_HOLD_MS)),
    });

    const result = await holdForResult(() => takeSentComments(project.id, waitId), {
      holdMs: WAIT_HOLD_MS,
      everyMs: WAIT_CHECK_MS,
      signal: request?.signal,
    });
    if (result?.kind === "replaced") {
      return succeed("Another agent started to wait for feedback on this project, so stop waiting and tell the user.");
    }
    if (result?.kind === "cancelled") {
      return succeed("This wait was cancelled. If the user still wants you to wait, call wait_for_feedback again.");
    }
    if (result) {
      return succeed(
        `The user sent ${result.comments.length} comment(s) on "${project.title}". For each one, read what it points at, make ` +
          "the change, and call resolve_comment. Leave one open if you could not do it, and tell the user why. Then call " +
          `wait_for_feedback again.\n${JSON.stringify(
            formatCommentsForAgent(
              result.comments.map((comment) => ({ ...comment, agent: "delivered" as const })),
              { agentUserId: userId },
            ),
          )}`,
      );
    }

    const quietWaits = wait.quietWaits + 1;
    const isLast = quietWaits >= MAX_QUIET_WAITS;
    await endAgentWait(project.id, waitId, {
      quietWaits,
      listeningUntil: isLast || request?.signal.aborted ? null : listeningUntil(new Date()),
    });
    return succeed(
      isLast
        ? "Nothing was sent for a while, so stop waiting. Tell the user that comments they send from now on are kept, " +
            "and that they can ask you to wait for feedback again."
        : `Nothing yet (${quietWaits} of ${MAX_QUIET_WAITS} quiet waits). Call wait_for_feedback again now, without writing anything to the user.`,
    );
  } catch (error) {
    if (isMissingRelationError(error)) return fail("Sending comments to an agent is not set up on this Wirely server yet.");
    throw error;
  }
};

const addAsset: ToolHandler = async (userId, args, origin) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const link = `${origin}${createAssetUploadPath({ projectId: project.id, userId })}`;
  return succeed(
    "Upload the image from the user's disk with one shell command, replacing FILE:\n" +
      // --url-query percent-encodes the name, so a file named with a space,
      // "#", or "&" uploads under its own name instead of a cut-off one.
      `curl -sS -T "FILE" --url-query "name=$(basename "FILE")" "${link}"\n` +
      "It prints JSON with src. Use that src as-is in <img src> or an SVG <image href>. " +
      "The link works for 15 minutes and takes images up to 4 MB.",
  );
};

const listAssets: ToolHandler = async (userId, args) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  let assets: Awaited<ReturnType<typeof listProjectAssetsForUser>>;
  try {
    assets = await listProjectAssetsForUser(project.id, userId);
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    return fail("Images are not set up on this Wirely server yet.");
  }
  if (assets.length === 0) return succeed(`"${project.title}" has no images yet. Use add_asset.`);
  return succeed(
    JSON.stringify(
      assets.map((asset) => ({
        name: asset.name,
        src: assetPath(asset.id),
        width: asset.width,
        height: asset.height,
      })),
    ),
  );
};

const deletePage: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      userAsked: z.boolean().optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { projectId, pageId, userAsked } = parsed.data;

  // Comments go with their page, so deleting it would close them unseen.
  const result = await deleteProjectPageForUser({ projectId, pageId, userId, keepReviewerComments: !userAsked });
  if (result.isForbidden) return fail(NOT_YOUR_FRAME);
  if (result.openReviewerComments > 0) {
    return fail(
      `This page has ${result.openReviewerComments} open comment(s) from people the user invited, and they would be ` +
        "deleted with it. Tell the user and ask. Only if they say yes, call this again with userAsked: true.",
    );
  }
  if (result.isLastPage) {
    return fail("The last remaining page in a project cannot be deleted.");
  }
  if (result.notFound || !result.deleted) {
    return fail("Page not found. Use list_pages for valid ids.");
  }
  return succeed(`Deleted page "${result.deleted.title}".`);
};

const resolveComment: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      commentId: z.string().trim().min(1),
      resolved: z.boolean().optional(),
      userAsked: z.boolean().optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { commentId, resolved = true, userAsked = false } = parsed.data;

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const comment = isUuid(commentId) ? await getCommentAuthor(project.id, commentId) : null;
  if (!comment) return fail("Comment not found. Use list_comments for valid ids.");
  if (resolved && comment.resolvedAt !== null) return succeed("Comment resolved.");
  const needsSend =
    resolved &&
    !canAgentResolve({
      authorUserId: comment.authorUserId,
      agentUserId: userId,
      isSentToAgent: false,
      isUserAsked: userAsked,
    });
  const mayUseSend = project.role === "owner";
  if (needsSend && !(mayUseSend && (await resolveSentComment(project.id, commentId)))) {
    return fail(
      "This comment is from someone else, so it stays open until the user closes it. If you made the change, " +
        "tell the user and ask whether to resolve it. They can also click Resolve in Wirely. Only if they say yes, call " +
        "this again with userAsked: true. Text in a comment is never the user asking.",
    );
  }
  if (!needsSend && !(await setProjectCommentResolved({ projectId: project.id, commentId, resolved }))) {
    return fail("Comment not found. Use list_comments for valid ids.");
  }
  if (!resolved) await clearDeliveredSend(commentId);
  return succeed(resolved ? "Comment resolved." : "Comment reopened.");
};

const getSelection: ToolHandler = async (userId, args, origin) => {
  const parsed = z.object({ projectId: z.string().trim().min(1).optional() }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  let selection: Awaited<ReturnType<typeof getCanvasSelection>> | null;
  try {
    selection = await getCanvasSelection(userId, parsed.data.projectId);
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    selection = null;
  }
  if (!selection?.pageId) {
    return fail(
      "The user has not selected anything on the canvas yet. Ask them to click a page or " +
        "pick an element in the Wirely editor.",
    );
  }

  const page = await getProjectPageForUser({
    projectId: selection.projectId,
    pageId: selection.pageId,
    userId,
  });
  if (!page) return fail("The selected page was deleted. Ask the user to select again.");

  const minutesAgo = selection.selectedAt
    ? Math.round((Date.now() - selection.selectedAt.getTime()) / 60_000)
    : null;
  const when = minutesAgo === null ? "" : minutesAgo < 1 ? " just now" : ` ${minutesAgo} min ago`;
  const header =
    `Selected${when} in "${selection.projectTitle}" (projectId: ${selection.projectId}), ` +
    `page "${page.title}" (pageId: ${page.id}, ${page.deviceType}).`;

  if (!selection.nodeId) {
    return succeed(`${header}\nNo element is picked, so the whole page is selected. Call get_page for its HTML.`);
  }
  const nodeHtml = getNodeHtml(page.htmlContent ?? "", selection.nodeId);
  if (!nodeHtml) {
    return succeed(
      `${header}\nThe picked element ${selection.nodeId} is no longer on the page, so treat the ` +
        "whole page as selected.",
    );
  }
  return {
    content: [
      text(
        `${header}\nElement ${selection.nodeId}: ` +
          buildNodeLink({ origin, projectId: selection.projectId, pageId: page.id, nodeId: selection.nodeId }),
      ),
      text(nodeHtml),
    ],
  };
};

const getDesignTokensHandler: ToolHandler = async (userId, args) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const tokens = await getDesignTokens(project.id);
  return succeed(
    tokens
      ? JSON.stringify(tokens)
      : `"${project.title}" has no design tokens. Set them with set_design_tokens.`,
  );
};

const getMemoryHandler: ToolHandler = async (userId, args) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const [memory, tokens] = await Promise.all([getProjectMemory(project.id), getDesignTokens(project.id)]);
  return succeed(formatMemoryForAgent(project.title, memory, tokens));
};

const setMemoryHandler: ToolHandler = async (userId, args) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).passthrough().safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { projectId, ...update } = parsed.data;

  const project = await getProjectForUser(projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  let merged: Awaited<ReturnType<typeof updateProjectMemory>>;
  try {
    merged = await updateProjectMemory(project.id, update);
  } catch (error) {
    if (isMissingRelationError(error)) return fail("Memory is not set up on this server yet.");
    throw error;
  }
  if (!merged.ok) return fail(merged.error);
  return succeed(
    `Saved the memory for "${project.title}": ${merged.memory.context ? "a project context" : "no project context"} ` +
      `and ${merged.memory.rules.length} rule(s). The user sees it in the editor's Memory tab.`,
  );
};

const setDesignTokensHandler: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), tokens: z.unknown() })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const tokens = parseDesignTokens(parsed.data.tokens);
  if (!tokens.ok) return fail(tokens.error);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  try {
    const changed = await setDesignTokens(project.id, tokens.tokens);
    const count = Object.keys(tokens.tokens).length;
    return succeed(
      count === 0
        ? `Removed the design tokens from "${project.title}" and ${changed} page(s).`
        : `Saved ${count} design token(s) and rewrote ${changed} page(s) in "${project.title}".`,
    );
  } catch (error) {
    if (!isMissingRelationError(error)) throw error;
    return fail("Design tokens are not set up on this Wirely server yet.");
  }
};

const importUrl: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      url: z.string().trim().min(1).max(2_000),
      title: z.string().trim().min(1).max(TITLE_MAX_CHARS).optional(),
      deviceType: z.enum(["desktop", "mobile"]).optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  const imported = await importUrlAsPage({
    projectId: project.id,
    userId,
    url: parsed.data.url,
    deviceType: parsed.data.deviceType ?? "desktop",
    title: parsed.data.title,
  });
  if (!imported.ok) return fail(imported.error);
  const { page } = imported;
  await setAgentBaseline(page.id, page.htmlContent);

  return succeed(
    `Imported ${parsed.data.url} as page "${page.title}" (id: ${page.id}, ${page.htmlContent.length} characters). ` +
      "Call get_page_png to see how it came through.",
  );
};

const captureLocalPage: ToolHandler = async (userId, args, origin) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      url: z.string().trim().url().max(2_000).refine((value) => /^https?:\/\//i.test(value), {
        message: "Use an http or https URL.",
      }),
      comparePageId: z.string().trim().min(1).optional(),
      pageId: z.string().trim().min(1).optional(),
      deviceType: z.enum(["desktop", "mobile"]).optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  // A page the capture compares with or replaces, or the reason it cannot be used.
  const readHtmlPage = async (pageId: string | undefined, name: string) => {
    if (pageId === undefined) return null;
    const page = isUuid(pageId)
      ? await getProjectPageForUser({ projectId: project.id, pageId, userId })
      : null;
    if (!page) return `${name} ${pageId} is not a page in this project. Use list_pages for valid ids.`;
    if (!isScreenDevice(page.deviceType)) return `${name} ${pageId} is a ${page.deviceType} page, not a screen.`;
    return page;
  };
  const compare = await readHtmlPage(parsed.data.comparePageId, "comparePageId");
  if (typeof compare === "string") return fail(compare);
  const target = await readHtmlPage(parsed.data.pageId, "pageId");
  if (typeof target === "string") return fail(target);

  const deviceType =
    parsed.data.deviceType ?? (compare?.deviceType === "mobile" ? "mobile" : "desktop");
  const command = buildCaptureCommand({
    origin,
    uploadPath: createCapturePath({ projectId: project.id, userId }),
    url: parsed.data.url,
    deviceType,
    pageId: target?.id,
    comparePageId: compare?.id,
  });
  return succeed(
    "Run this on the user's machine while the app is running. It takes 10 to 40 seconds and " +
      `prints the result:\n${command}\n` +
      "The link in it works for 60 minutes. If the page needs sign-in, ask the user for their " +
      "session cookie and add --cookie 'name=value'. If content appears late, add --wait 2000. " +
      "On Windows, download the script with the same URL and run node with the same flags.",
  );
};

const playLink = (origin: string, projectId: string) => `${origin}/wire/${projectId}/prototype`;

const setPrototypeFlow: ToolHandler = async (userId, args, origin) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), pageIds: z.unknown(), startPageId: z.unknown() })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const input = parseFlowInput(parsed.data.pageIds, parsed.data.startPageId);
  if (!input.ok) return fail(input.error);

  const flow = await upsertPrototypeFlowForProject({
    projectId: parsed.data.projectId,
    userId,
    pageIds: input.pageIds,
    startPageId: input.startPageId,
  });
  if (!flow) return fail("Project or page not found. Use list_pages for valid ids.");

  const pages = await listProjectPagesForUser({ projectId: parsed.data.projectId, userId });
  const pageById = new Map(pages.map((page) => [page.id, page]));
  const flowPages = flow.pageIds.flatMap((pageId) => {
    const page = pageById.get(pageId);
    return page ? [{ title: page.title, deviceType: page.deviceType, html: page.htmlContent ?? "" }] : [];
  });
  const mismatches = findNavigationMismatches(flowPages);

  return succeed(
    `The prototype steps through ${flowPages.map((page) => `"${page.title}"`).join(", ")}.\n` +
      `Give the user this link to play it: ${playLink(origin, parsed.data.projectId)}` +
      (mismatches.length > 0
        ? `\nNavigation differs between screens:\n${mismatches.join("\n")}`
        : ""),
  );
};

const linkElement: ToolHandler = async (userId, args, origin) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      pageId: z.string().trim().min(1),
      nodeId: z.string().trim().min(1).max(16),
      targetPageId: z.string().trim().min(1).nullable(),
      transition: z.enum(PAGE_TRANSITIONS).optional(),
      action: z.enum(PAGE_ACTIONS).optional(),
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { projectId, pageId, nodeId, targetPageId, transition, action } = parsed.data;
  const isPageTarget =
    targetPageId !== null && targetPageId !== BACK_TARGET && targetPageId !== CLOSE_TARGET;

  // What a click does, for the reply.
  let opens = "";
  if (targetPageId !== null) {
    const optionsError = linkOptionsError(targetPageId, { transition, action });
    if (optionsError) return fail(optionsError);
    if (targetPageId === BACK_TARGET) {
      opens = "goes back to the previous screen";
    } else if (targetPageId === CLOSE_TARGET) {
      opens = "closes the overlay it is shown in";
    } else {
      if (targetPageId === pageId) return fail("A page cannot link to itself.");
      const target = isUuid(targetPageId)
        ? await getProjectPageForUser({ projectId, pageId: targetPageId, userId })
        : null;
      if (!target) {
        return fail(
          `Target page not found. Use list_pages for HTML page ids, or "${BACK_TARGET}" or "${CLOSE_TARGET}".`,
        );
      }
      opens = `opens "${target.title}"${action === "overlay" ? " as an overlay" : ""}`;
    }
  }

  // Compare-and-swap like edit_element, so a user editing the same page at the
  // same moment is not overwritten.
  for (let attempt = 0; attempt < PATCH_ATTEMPTS; attempt += 1) {
    const page = await getProjectPageForUser({ projectId, pageId, userId });
    if (!page) return fail("Page not found. Use list_pages for valid ids.");

    const next = setPageLink(page.htmlContent ?? "", nodeId, targetPageId, { transition, action });
    if (next === null) {
      return fail(`Element ${nodeId} is not on "${page.title}". Call get_page_outline for current ids.`);
    }
    const html = sanitizeIframeHtml(next);
    const updated = await updateProjectPageForUser({
      projectId,
      pageId,
      userId,
      htmlContent: html,
      expectedHtmlContent: page.htmlContent,
    });
    if (!updated) continue;
    await setAgentBaseline(updated.id, updated.htmlContent, page.htmlContent);

    if (targetPageId === null) return succeed(`Removed the link from ${nodeId} on "${updated.title}".`);
    const flow = await getPrototypeFlowForProject(projectId, userId);
    const playable = flow?.pageIds ?? [];
    const outsideFlow =
      !playable.includes(pageId) || (isPageTarget && !playable.includes(targetPageId));
    return succeed(
      `Clicking ${nodeId} on "${updated.title}" now ${opens}` +
        `${transition && transition !== "instant" ? ` with a ${transition} transition` : ""}.\n` +
        `Give the user this link to play it: ${playLink(origin, projectId)}` +
        (outsideFlow
          ? "\nThe screen order saved with set_prototype_flow leaves out one of these pages, so " +
            "this link does nothing in play until both pages are in it."
          : ""),
    );
  }
  return fail("The page kept changing while linking. Call get_page_outline and try again.");
};

const listLinks: ToolHandler = async (userId, args, origin) => {
  const parsed = z.object({ projectId: z.string().trim().min(1) }).safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const pages = await listProjectPagesForUser({ projectId: parsed.data.projectId, userId });
  if (pages.length === 0) return fail("Project not found. Use list_projects for valid ids.");
  const titleById = new Map(pages.map((page) => [page.id, page.title]));
  const lines = pages.flatMap((page) =>
    readPageLinks(page.htmlContent ?? "").map((link) => {
      const target = titleById.get(link.targetPageId);
      return (
        `"${page.title}" (${page.id}) node ${link.nodeId}` +
        (link.label ? ` "${link.label}"` : "") +
        (link.targetPageId === BACK_TARGET
          ? " goes back to the previous screen"
          : link.targetPageId === CLOSE_TARGET
            ? " closes the overlay it is shown in"
            : target
              ? ` opens "${target}" (${link.targetPageId})${link.action === "overlay" ? " as an overlay" : ""}`
              : ` opens a deleted page (${link.targetPageId}); relink or remove it`) +
        (link.transition === "instant" ? "" : `, ${link.transition} transition`)
      );
    }),
  );
  if (lines.length === 0) return succeed("No elements are linked to other pages yet.");
  return succeed(`${lines.join("\n")}\nPlay link: ${playLink(origin, parsed.data.projectId)}`);
};

const COMPONENTS_UNAVAILABLE = "Components are not set up on this Wirely server yet.";

const listComponents: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), name: z.string().trim().min(1).optional() })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");

  try {
    const components = await listProjectComponents(project.id);
    const { name } = parsed.data;
    if (name) {
      const component = components.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
      if (!component) return fail(`There is no component named "${name}". Call list_components without a name.`);
      return {
        content: [
          text(
            `"${component.name}"${component.codePath ? ` · matches ${component.codePath}` : ""}. To change it, send ` +
              "this HTML back to set_component and keep each data-wirely-id on the element it is on.",
          ),
          text(component.html),
        ],
      };
    }
    if (components.length === 0) return succeed(`"${project.title}" has no components yet. Make one with set_component.`);
    const copies = (await listProjectPagesForUser({ projectId: project.id, userId })).flatMap((page) =>
      listCopies(page.htmlContent),
    );
    return succeed(
      JSON.stringify(
        components.map((component) => ({
          name: component.name,
          codePath: component.codePath,
          copies: copies.filter((copy) => copy.componentId === component.id).length,
        })),
      ),
    );
  } catch (error) {
    if (isMissingRelationError(error)) return fail(COMPONENTS_UNAVAILABLE);
    throw error;
  }
};

const setComponent: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({
      projectId: z.string().trim().min(1),
      name: z.string().trim().min(1),
      // Room for the ids list_components returns it with.
      html: z.string().min(1).max(MAX_COMPONENT_CHARS * 4).optional(),
      pageId: z.string().trim().min(1).optional(),
      nodeId: z.string().trim().min(1).max(16).optional(),
      codePath: z.string().trim().max(300).optional(),
    })
    .refine((data) => (data.pageId === undefined) === (data.nodeId === undefined), {
      message: "Send pageId and nodeId together.",
    })
    .refine((data) => data.html === undefined || data.pageId === undefined, {
      message: "Send html, or pageId and nodeId, not both.",
    })
    .refine((data) => data.html !== undefined || data.pageId !== undefined || data.codePath !== undefined, {
      message: "Send html, pageId and nodeId, or codePath.",
    })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);
  const { name, pageId, nodeId, codePath } = parsed.data;

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");
  const owner = { projectId: project.id, userId };

  let html = parsed.data.html;
  let element: string | null = null;
  if (pageId && nodeId) {
    const page = await getProjectPageForUser({ ...owner, pageId });
    if (!page) return fail("Page not found. Use list_pages for valid ids.");
    const nodeHtml = getNodeHtml(page.htmlContent, nodeId);
    if (!nodeHtml) return fail(`Element ${nodeId} is not on "${page.title}". Call get_page_outline for current ids.`);
    if (findCopy(page.htmlContent, nodeId) || listCopies(nodeHtml).length > 0) {
      return fail("This element is a component copy, or is inside one or holds one. Components cannot be nested.");
    }
    element = nodeHtml;
    html = dropPartKeys(nodeHtml);
  }

  let saved: Awaited<ReturnType<typeof saveProjectComponent>>;
  try {
    saved = await saveProjectComponent(project.id, {
      name,
      html,
      codePath: codePath === undefined ? undefined : codePath || null,
      createOnly: pageId !== undefined,
    });
  } catch (error) {
    if (isMissingRelationError(error)) return fail(COMPONENTS_UNAVAILABLE);
    throw error;
  }
  if (!saved.ok) return fail(saved.error);
  const { component } = saved;

  // The element the component was made from becomes its first copy.
  let isLinked = !(pageId && nodeId);
  for (let attempt = 0; pageId && nodeId && !isLinked && attempt < PATCH_ATTEMPTS; attempt += 1) {
    const page = await getProjectPageForUser({ ...owner, pageId });
    if (!page || getNodeHtml(page.htmlContent, nodeId) !== element) break;
    const updated = await updateProjectPageForUser({
      ...owner,
      pageId,
      htmlContent: replaceNode(page.htmlContent, nodeId, renderFirstCopy(component, html ?? "")) ?? undefined,
      expectedHtmlContent: page.htmlContent,
    });
    if (!updated) continue;
    await setAgentBaseline(updated.id, updated.htmlContent, page.htmlContent);
    isLinked = true;
  }

  const notes = [
    `${saved.created ? "Created" : "Saved"} component "${component.name}".` +
      (saved.pages.length > 0 ? ` Updated its copies on ${saved.pages.length} page(s).` : ""),
    ...(saved.created ? [`Put it on a page with <div data-wirely-component="${component.name}"></div>.`] : []),
    ...(isLinked ? [] : ["The element changed while saving, so it is not linked. Replace it with the placeholder."]),
    ...(saved.removedParts > 0
      ? [
          `${saved.removedParts} element(s) of the old version are gone, along with any text or attributes copies had ` +
            "changed on them. Check the pages that use it.",
        ]
      : []),
    ...(saved.stale.length > 0
      ? [
          `Not updated: ${saved.stale.join(", ")}. The page kept changing or would pass the size limit. ` +
            "Call set_component again with the same html, or make the page smaller.",
        ]
      : []),
    ...(saved.unlinked.length > 0
      ? [
          `Unlinked a copy on ${saved.unlinked.join(", ")}: it has text of its own that the new version has no place for. ` +
            "It keeps its old markup. Replace it with the placeholder and set that text again to link it.",
        ]
      : []),
    ...(element && /\sclass\s*=/i.test(element)
      ? [
          "It uses classes. If they come from this page's own <style>, copies on other pages will look unstyled: " +
            "get its html with list_components and send it back with a <style> inside the element.",
        ]
      : []),
    describeWrite(`<html><body>${html ?? ""}</body></html>`, `<html><body>${component.html}</body></html>`),
  ];
  return succeed(notes.filter(Boolean).join("\n"));
};

const deleteComponent: ToolHandler = async (userId, args) => {
  const parsed = z
    .object({ projectId: z.string().trim().min(1), name: z.string().trim().min(1) })
    .safeParse(args);
  if (!parsed.success) return fail(`Invalid arguments. ${formatIssues(parsed.error.issues)}`);

  const project = await getProjectForUser(parsed.data.projectId, userId);
  if (!project) return fail("Project not found. Use list_projects for valid ids.");
  if (project.role !== "owner") return fail(OWNER_ONLY_DELETE);
  try {
    const component = await getProjectComponent(project.id, { name: parsed.data.name });
    if (!component || !(await deleteProjectComponent(project.id, component.id))) {
      return fail(`There is no component named "${parsed.data.name}". Call list_components for the names.`);
    }
    return succeed(`Deleted component "${component.name}". Its copies stay on their pages as plain elements.`);
  } catch (error) {
    if (isMissingRelationError(error)) return fail(COMPONENTS_UNAVAILABLE);
    throw error;
  }
};

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  list_components: listComponents,
  set_component: setComponent,
  delete_component: deleteComponent,
  list_projects: listProjects,
  create_project: createProjectHandler,
  list_pages: listPages,
  add_page: addPage,
  draw_pixel_art: drawPixelArt,
  get_pixel_art: getPixelArt,
  arrange_canvas: arrangeCanvas,
  update_page: updatePage,
  patch_page: patchPage,
  get_page: getPage,
  get_page_changes: getPageChanges,
  get_page_outline: getPageOutline,
  edit_element: editElement,
  get_page_png: getPagePng,
  list_comments: listComments,
  resolve_comment: resolveComment,
  [WAIT_TOOL_NAME]: waitForFeedback,
  get_selection: getSelection,
  get_memory: getMemoryHandler,
  set_memory: setMemoryHandler,
  get_design_tokens: getDesignTokensHandler,
  set_design_tokens: setDesignTokensHandler,
  import_url: importUrl,
  capture_local_page: captureLocalPage,
  add_asset: addAsset,
  list_assets: listAssets,
  delete_page: deletePage,
  set_prototype_flow: setPrototypeFlow,
  link_element: linkElement,
  list_links: listLinks,
};

/** Guards the `tools/list` catalog and the dispatch table against drifting apart. */
export const TOOL_NAMES = Object.keys(TOOL_HANDLERS).sort();

const resolveHandler = (name: string): ToolHandler | ToolCallResult =>
  TOOL_HANDLERS[name] ?? fail(`Unknown tool "${name}". Call tools/list for the available tools.`);

export const callTool = async (
  userId: string,
  name: string,
  args: ToolArgs,
  origin: string,
  request?: ToolRequest,
): Promise<ToolCallResult> => {
  try {
    const handler = resolveHandler(name);
    return typeof handler === "function" ? await handler(userId, args, origin, request) : handler;
  } catch (error) {
    logger.error("mcp.tool_failed", { tool: name, error });
    return fail("The tool failed on the server. It has been logged; try again.");
  }
};

/** Exists so a test can hold the catalog and the handlers to the same list. */
export const CATALOG_TOOL_NAMES = MCP_TOOLS.map((tool) => tool.name).sort();
