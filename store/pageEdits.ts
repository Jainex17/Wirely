/**
 * The one way the editor writes a page the user changed by hand: the
 * inspector, the layers panel, and direct manipulation on the canvas all go
 * through `commitPageEdit`, so each edit shows at once, can be undone, and is
 * put back if the save fails.
 */
import { toast } from "@/components/ui/sonner";
import { assetArtboardHtml, assetImageMarkup, type DraggedAsset } from "@/lib/assetDrag";
import {
  detachCopy,
  dropPartKeys,
  findBrokenCopy,
  findCopy,
  listCopies,
  type ComponentVersion,
  type ProjectComponent,
  renderCopy,
  renderFirstCopy,
  replaceNode,
  syncComponents,
} from "@/lib/components";
import { htmlHistory } from "@/lib/htmlHistory";
import { logger } from "@/lib/logger";
import { freezeElement } from "@/lib/nodeFreeze";
import { carryNodeIds, findNodeSpan, getNodeHtml, keepAddedNodeIds, stampNodeIds } from "@/lib/pageNodes";
import {
  appendToPage,
  carryIconStylesheet,
  copyNode,
  copyNodeMarkup,
  type DropTarget,
  duplicateNode,
  insertAtNode,
  insertNode,
  type InsertPosition,
  moveNode,
  removeNode,
  setNodeHidden,
  transferNode,
  wrapNode,
} from "@/lib/pageTree";
import { mergePixelEdit } from "@/lib/pixelArt";
import { PAGE_HTML_MAX_CHARS, type PageDeviceType } from "@/lib/types";
import { readArtboardSize } from "@/lib/vectorArtboard";
import { getCanvasFrame } from "@/store/canvasDrop";
import { useEditorStore } from "@/store/useEditorStore";

interface PageSave {
  pageId: string;
  html: string;
  before: string;
  /** Makes the same change to a newer version of the page. Without it, a newer version is a conflict. */
  edit?: (html: string) => string | null;
}

const SAVE_ATTEMPTS = 4;
const SAVE_TIMEOUT_MS = 30_000;

/** Someone else changed the page first and the edit does not fit what is there now. */
class PageConflictError extends Error {
  constructor(readonly latest: { pageId: string; html: string } | null) {
    super("The page changed since this edit.");
  }
}

/** The last save of each page, which the next one waits for, so quick edits land in order. */
const pageSaves = new Map<string, Promise<unknown>>();

const afterEarlierSaves = (pageIds: string[], save: () => Promise<void>) => {
  const earlier = pageIds.flatMap((pageId) => pageSaves.get(pageId) ?? []);
  const saving = earlier.length > 0 ? Promise.all(earlier).then(save) : save();
  // The next edit saves whether or not this one did.
  const settled = saving.catch(() => undefined);
  for (const pageId of pageIds) pageSaves.set(pageId, settled);
  void settled.then(() => {
    for (const pageId of pageIds) if (pageSaves.get(pageId) === settled) pageSaves.delete(pageId);
  });
  return saving;
};

/**
 * Saves pages all together or not at all, each only onto the HTML its edit was
 * made from. A teammate or an agent may have written the page since, so a
 * single page's edit is then made again on the version that is there: on a
 * sprite its own cells, on any other page the edit itself. Counted in the
 * editor's saving indicator. Throws when the save fails.
 */
const persistPagesHtml = async (projectId: string, pages: PageSave[]) => {
  const { beginSaving, endSaving } = useEditorStore.getState();
  const [only] = pages;
  const save = async () => {
    let next = pages.map(({ pageId, html, before }) => ({
      id: pageId,
      htmlContent: html,
      expectedHtmlContent: before,
    }));
    for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
      const response = await fetch(`/api/projects/${projectId}/pages`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pages: next }),
        // A request that hangs would hold back every later edit to the frame.
        signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
      });
      if (response.ok) {
        // Shows what was merged in, unless a newer edit is already on top.
        const { pages: shown, setPageHtml } = useEditorStore.getState();
        const isShown = shown.find((page) => page.id === only.pageId)?.iframeHtml === only.html;
        const [{ htmlContent, expectedHtmlContent }] = next;
        if (htmlContent !== only.html) {
          if (isShown) setPageHtml(only.pageId, htmlContent);
          // Even under a newer edit, so undoing that one leads back to this one.
          htmlHistory.rebase(
            { pageId: only.pageId, before: only.before, after: only.html },
            { before: expectedHtmlContent, after: htmlContent },
          );
        }
        return;
      }
      if (response.status !== 409) throw new Error(`Page save failed with status ${response.status}`);
      if (pages.length > 1) throw new PageConflictError(null);

      const current = ((await response.json().catch(() => null)) as { htmlContent?: string } | null)?.htmlContent;
      if (current === undefined) throw new PageConflictError(null);
      const before = stampNodeIds(only.before);
      const stamped = stampNodeIds(carryNodeIds(current, before));
      const repeated = mergePixelEdit(current, only.before, only.html) ?? only.edit?.(stamped) ?? null;
      const merged =
        repeated && keepAddedNodeIds({ before: stamped, after: repeated }, { before, after: only.html });
      if (merged === null) throw new PageConflictError({ pageId: only.pageId, html: current });
      next = [{ id: only.pageId, htmlContent: merged, expectedHtmlContent: current }];
    }
    throw new Error("The page kept changing.");
  };
  beginSaving();
  try {
    await afterEarlierSaves(pages.map((page) => page.pageId), save);
  } finally {
    endSaving();
  }
};

interface CommitOptions {
  /** False keeps the edit out of undo, for the id stamping save and for undo itself. */
  record?: boolean;
  /** True for an edit that renders a copy afresh, which may change its layout. */
  allowLayoutChange?: boolean;
  /** False for an edit that writes a whole page it built earlier, which would undo anyone's newer change. */
  canRepeat?: boolean;
  failureMessage?: string;
  invalidMessage?: string;
}

/** Ids of the components the store holds, as copies spell them. */
const knownComponentIds = () =>
  new Set(useEditorStore.getState().components.map((component) => component.id.toLowerCase()));

const findComponent = (componentId: string) =>
  useEditorStore.getState().components.find((component) => component.id.toLowerCase() === componentId);

/**
 * Applies an edit to each listed page's current HTML, stamped so node ids
 * resolve, then shows and saves the results together. Returns the new HTML
 * per page, or null when any edit could not apply, in which case no page
 * changes. A failed save puts every page back.
 */
export const commitPagesEdit = (
  projectId: string,
  edits: Record<string, (html: string) => string | null>,
  {
    record = true,
    allowLayoutChange = false,
    canRepeat = true,
    failureMessage = "Could not save the change. Try again.",
    invalidMessage = "This element changed on the frame. Pick it again.",
  }: CommitOptions = {},
) => {
  const state = useEditorStore.getState();
  const changes: Array<{ pageId: string; before: string; after: string }> = [];
  for (const [pageId, edit] of Object.entries(edits)) {
    const before = state.pages.find((page) => page.id === pageId)?.iframeHtml;
    if (before === undefined) return null;
    const source = stampNodeIds(before);
    const after = edit(source);
    if (after === null) {
      toast.error(invalidMessage);
      return null;
    }
    // Only new edits are checked. Undo and redo go unrecorded and put back a
    // state the page already had, layout changes from a reset included.
    const broken = record && !allowLayoutChange ? findBrokenCopy(source, after, knownComponentIds()) : null;
    if (broken) {
      toast.error(`This is a copy of "${findComponent(broken)?.name}". Detach it to change its layout.`);
      return null;
    }
    changes.push({ pageId, before, after });
  }
  const result = Object.fromEntries(changes.map(({ pageId, after }) => [pageId, after]));
  const changed = changes.filter(({ before, after }) => before !== after);
  if (changed.length === 0) return result;

  for (const { pageId, after } of changed) state.setPageHtml(pageId, after);
  if (record) htmlHistory.record(changed);
  persistPagesHtml(
    projectId,
    changed.map(({ pageId, before, after }) => ({
      pageId,
      html: after,
      before,
      ...(canRepeat ? { edit: edits[pageId] } : {}),
    })),
  ).catch((error: unknown) => {
    logger.error("page_edit_save_failed", { pageIds: changed.map(({ pageId }) => pageId), projectId, error });
    // The pages go back together or not at all. Putting back only the pages
    // nothing newer landed on would, for a move, take the element off the
    // target while the source keeps a later edit made without it.
    const latest = useEditorStore.getState();
    const htmlOf = (pageId: string) => latest.pages.find((page) => page.id === pageId)?.iframeHtml;
    const conflict = error instanceof PageConflictError ? error : null;
    if (changed.every(({ pageId, after }) => htmlOf(pageId) === after)) {
      for (const { pageId, before } of changed) {
        latest.setPageHtml(pageId, conflict?.latest?.pageId === pageId ? conflict.latest.html : before);
      }
    }
    toast.error(conflict ? "This frame changed before your last edit was saved, so the edit was not kept." : failureMessage);
  });
  return result;
};

/** `commitPagesEdit` for one page. Returns its new HTML, or null when the edit could not apply. */
export const commitPageEdit = (
  projectId: string,
  pageId: string,
  edit: (html: string) => string | null,
  options?: CommitOptions,
) => commitPagesEdit(projectId, { [pageId]: edit }, options)?.[pageId] ?? null;

export type ElementAction = "duplicate" | "delete" | "wrap" | "hide" | "show";

/**
 * Runs a layer action on the picked element, then selects what the user would
 * expect next: the copy, the new frame, or nothing after a delete.
 */
export const runElementAction = (projectId: string, action: ElementAction) => {
  const { selectedNode } = useEditorStore.getState();
  if (!selectedNode) return;
  const { pageId, nodeId } = selectedNode;
  let newId: string | null = null;
  const next = commitPageEdit(projectId, pageId, (html) => {
    if (action === "duplicate" || action === "wrap") {
      const result = action === "duplicate" ? duplicateNode(html, nodeId) : wrapNode(html, nodeId);
      newId = result?.newId ?? null;
      return result?.html ?? null;
    }
    if (action === "delete") return removeNode(html, nodeId);
    return setNodeHidden(html, nodeId, action === "hide");
  });
  if (next === null) return;
  const { setSelectedNode } = useEditorStore.getState();
  if (action === "delete") {
    setSelectedNode(null);
  } else if (newId) {
    setSelectedNode({
      pageId,
      nodeId: newId,
      tag: action === "wrap" ? "div" : selectedNode.tag,
      color: null,
      background: null,
    });
  }
};

/** Moves an element next to or into another on the same page. */
export const moveElement = (
  projectId: string,
  pageId: string,
  nodeId: string,
  targetId: string,
  position: InsertPosition,
) =>
  commitPageEdit(projectId, pageId, (html) => moveNode(html, nodeId, targetId, position), {
    invalidMessage: "An element cannot go there. Drop it next to or into another element.",
  });

const pageHtml = (pageId: string) =>
  useEditorStore.getState().pages.find((page) => page.id === pageId)?.iframeHtml ?? null;

const selectNew = (pageId: string, nodeId: string, tag: string) => {
  const { setFocusedPage, setSelectedNode } = useEditorStore.getState();
  setFocusedPage(pageId);
  setSelectedNode({ pageId, nodeId, tag, color: null, background: null });
};

/**
 * The element as markup that renders the same on any page, read from how the
 * canvas drew it. Null when the page is not drawn yet or the element is gone.
 * A copy's root keeps its own markup instead, so it stays linked.
 */
const frozenMarkup = (pageId: string, nodeId: string) => {
  const html = pageHtml(pageId);
  if (html !== null) {
    const known = knownComponentIds();
    const isCopyRoot = listCopies(stampNodeIds(html)).some(
      (copy) => copy.rootId === nodeId && known.has(copy.componentId),
    );
    if (isCopyRoot) return copyNodeMarkup(html, nodeId);
  }
  const frame = getCanvasFrame(pageId);
  return html !== null && frame ? freezeElement(html, nodeId, frame.root) : null;
};

/**
 * Moves or copies an element to a drop anywhere on the canvas, then picks it
 * where it landed. On its own page the markup moves as it is, since the same
 * CSS applies. To another page it goes self-contained, and both pages save
 * together, so a failed save never loses or doubles it.
 */
export const dropElement = (
  projectId: string,
  from: { pageId: string; nodeId: string; tag: string },
  to: { pageId: string; target: DropTarget },
  copy: boolean,
) => {
  const invalidMessage = "An element cannot go there. Drop it next to or into another element.";
  if (from.pageId === to.pageId) {
    if (to.target === "end") return;
    const { nodeId: targetId, position } = to.target;
    if (!copy) {
      moveElement(projectId, from.pageId, from.nodeId, targetId, position);
      return;
    }
    let newId: string | null = null;
    const next = commitPageEdit(
      projectId,
      from.pageId,
      (html) => {
        const result = copyNode(html, from.nodeId, targetId, position);
        newId = result?.newId ?? null;
        return result?.html ?? null;
      },
      { invalidMessage },
    );
    if (next !== null && newId) selectNew(from.pageId, newId, from.tag);
    return;
  }

  const markup = frozenMarkup(from.pageId, from.nodeId);
  const sourceHtml = pageHtml(from.pageId);
  if (markup === null || sourceHtml === null) {
    toast.error("This element changed on the frame. Pick it again.");
    return;
  }
  let newId: string | null = null;
  const edits: Record<string, (html: string) => string | null> = {
    [to.pageId]: (html) => {
      const result = transferNode({
        sourceHtml,
        targetHtml: html,
        nodeId: from.nodeId,
        target: to.target,
        markup,
        copy: true,
      });
      newId = result?.newId ?? null;
      return result?.target ?? null;
    },
  };
  if (!copy) edits[from.pageId] = (html) => removeNode(html, from.nodeId);
  const next = commitPagesEdit(projectId, edits, { invalidMessage });
  if (next !== null && newId) selectNew(to.pageId, newId, from.tag);
};

/**
 * The element Cmd+C or Cmd+X took, self-contained so it pastes the same into
 * any page. Module state, so it outlives a switch between projects.
 */
let clipboard: { markup: string; sourceHtml: string; tag: string } | null = null;

/** Copies the picked element, and with `cut` removes it. Returns whether anything was copied. */
export const copySelectedElement = (projectId: string, cut: boolean) => {
  const { selectedNode } = useEditorStore.getState();
  if (!selectedNode) return false;
  const { pageId, nodeId, tag } = selectedNode;
  const markup = frozenMarkup(pageId, nodeId);
  const sourceHtml = pageHtml(pageId);
  if (markup === null || sourceHtml === null) return false;
  clipboard = { markup, sourceHtml, tag };
  // Also as text, so the element can be pasted into a prompt or a code editor.
  void navigator.clipboard?.writeText(markup).catch(() => undefined);
  if (cut) {
    const next = commitPageEdit(projectId, pageId, (html) => removeNode(html, nodeId));
    if (next !== null) useEditorStore.getState().setSelectedNode(null);
  }
  return true;
};

/**
 * Pastes the copied element right after the picked element, as its sibling,
 * or at the end of the focused page when nothing is picked. Returns whether
 * anything was pasted.
 */
export const pasteElement = (projectId: string) => {
  if (!clipboard) return false;
  const { markup, sourceHtml, tag } = clipboard;
  const { selectedNode, focusedPageId, pages } = useEditorStore.getState();
  const pageId = selectedNode?.pageId ?? focusedPageId;
  const page = pages.find((candidate) => candidate.id === pageId);
  if (!pageId || !page || page.deviceType === "vector") return false;
  let newId: string | null = null;
  const next = commitPageEdit(
    projectId,
    pageId,
    (html) => {
      const result = selectedNode
        ? insertNode(html, selectedNode.nodeId, "after", markup)
        : appendToPage(html, markup);
      newId = result?.newId ?? null;
      return result ? carryIconStylesheet(sourceHtml, result.html) : null;
    },
    { invalidMessage: "The element cannot go there. Pick another element." },
  );
  if (next !== null && newId) selectNew(pageId, newId, tag);
  return true;
};

/**
 * Drops a project image into a page and picks it: relative to a layer from the
 * layers panel, at the end of a page dropped on in the pages panel, or at the
 * element under the drop on the canvas.
 */
export const insertAsset = (
  projectId: string,
  pageId: string,
  asset: DraggedAsset,
  target: { nodeId: string; position: InsertPosition } | { nodeId: string; isSvg: boolean } | "end",
) => {
  let newId: string | null = null;
  const markup = assetImageMarkup(asset);
  const next = commitPageEdit(
    projectId,
    pageId,
    (html) => {
      const result =
        target === "end"
          ? appendToPage(html, markup)
          : "position" in target
            ? insertNode(html, target.nodeId, target.position, markup)
            : insertAtNode(html, target, markup);
      newId = result?.newId ?? null;
      return result?.html ?? null;
    },
    { invalidMessage: "The image cannot go there. Drop it on another element." },
  );
  if (next === null || !newId) return;
  const { setFocusedPage, setSelectedNode } = useEditorStore.getState();
  setFocusedPage(pageId);
  setSelectedNode({ pageId, nodeId: newId, tag: "img", color: null, background: null });
};

/**
 * Creates a page with its content on the open tab and shows it. One request,
 * so a failure leaves nothing behind to roll back. Null when it failed.
 */
export const createFrame = async (
  projectId: string,
  frame: { title: string; deviceType: PageDeviceType; htmlContent: string },
) => {
  const { activeTabId, beginSaving, endSaving } = useEditorStore.getState();
  beginSaving();
  let page: { id: string; htmlContent: string };
  try {
    const response = await fetch(`/api/projects/${projectId}/pages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...frame, tabId: activeTabId }),
    });
    const payload = (await response.json().catch(() => null)) as {
      page?: { id: string; htmlContent: string };
    } | null;
    if (!response.ok || !payload?.page) throw new Error(`Page creation failed with status ${response.status}`);
    page = payload.page;
  } catch (error) {
    logger.error("frame_create_failed", { projectId, error });
    toast.error("Could not add the frame. Try again.");
    return null;
  } finally {
    endSaving();
  }
  const state = useEditorStore.getState();
  // The page poll may have brought it in already.
  if (!state.pages.some((existing) => existing.id === page.id)) {
    state.createPage(frame.title, undefined, page.id, frame.deviceType);
    state.setPageHtml(page.id, page.htmlContent);
  }
  return page;
};

/**
 * Makes a dropped project image its own page: a vector page the size of the
 * image, centred on the drop point, the same kind of page an agent's add_page
 * makes for artwork that is not a screen.
 */
export const createAssetPage = async (projectId: string, asset: DraggedAsset, center: { x: number; y: number }) => {
  const page = await createFrame(projectId, {
    title: asset.name,
    deviceType: "vector",
    htmlContent: assetArtboardHtml(asset),
  });
  if (!page) return;
  const { width, height } = readArtboardSize(page.htmlContent);
  const state = useEditorStore.getState();
  state.setPagePosition(page.id, { x: center.x - width / 2, y: center.y - height / 2 });
  state.setFocusedPage(page.id);
};

const rootTag = (html: string) => /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(html)?.[1].toLowerCase() ?? "div";

/**
 * Inserts a copy of a component after the picked element, or at the end of the
 * focused page when nothing is picked, then picks it.
 */
export const insertComponent = (projectId: string, component: ProjectComponent) => {
  const { selectedNode, focusedPageId, pages } = useEditorStore.getState();
  const page = pages.find((candidate) => candidate.id === (selectedNode?.pageId ?? focusedPageId));
  if (!page) {
    toast.error("Pick a frame first.");
    return;
  }
  if (page.deviceType === "vector") {
    toast.error("A component cannot go on a vector frame.");
    return;
  }
  // A frame that has a copy also has the icon font the component may draw with.
  const iconSource = pages.find((candidate) =>
    listCopies(candidate.iframeHtml ?? "").some((copy) => copy.componentId === component.id.toLowerCase()),
  )?.iframeHtml;
  let newId: string | null = null;
  const next = commitPageEdit(
    projectId,
    page.id,
    (html) => {
      const markup = renderCopy(component);
      // Inside a copy would change its layout, so the new one goes after it.
      const targetId = selectedNode && (findCopy(html, selectedNode.nodeId)?.rootId ?? selectedNode.nodeId);
      const result = targetId ? insertNode(html, targetId, "after", markup) : appendToPage(html, markup);
      newId = result?.newId ?? null;
      if (!result) return null;
      return iconSource ? carryIconStylesheet(iconSource, result.html) : result.html;
    },
    { invalidMessage: "The component cannot go there. Pick another element." },
  );
  if (next !== null && newId) selectNew(page.id, newId, rootTag(component.html));
};

/**
 * Makes a component from the picked element and turns the element into its
 * first copy. Returns whether the component was saved.
 */
export const createComponent = async (projectId: string, name: string) => {
  const { selectedNode } = useEditorStore.getState();
  if (!selectedNode) return false;
  const { pageId, nodeId } = selectedNode;
  const html = pageHtml(pageId);
  const frame = getCanvasFrame(pageId);
  const frozen = html !== null && frame ? freezeElement(html, nodeId, frame.root, true) : null;
  // Leftover copies of a deleted component inside it share part keys.
  const markup = frozen && dropPartKeys(frozen);
  if (html === null || markup === null) {
    toast.error("This element changed on the frame. Pick it again.");
    return false;
  }
  const original = getNodeHtml(stampNodeIds(html), nodeId);

  let component: ProjectComponent;
  try {
    const response = await fetch(`/api/projects/${projectId}/components`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, html: markup }),
    });
    const payload = (await response.json().catch(() => null)) as {
      component?: ProjectComponent;
      error?: string;
    } | null;
    if (!response.ok || !payload?.component) {
      toast.error(payload?.error ?? "Could not create the component. Try again.");
      return false;
    }
    component = payload.component;
  } catch (error) {
    logger.error("component_create_failed", { projectId, error });
    toast.error("Could not create the component. Try again.");
    return false;
  }
  const { components, setComponents } = useEditorStore.getState();
  setComponents([...components.filter((candidate) => candidate.id !== component.id), component]);

  const next = commitPageEdit(
    projectId,
    pageId,
    // An element edited while the request ran is left as the user has it now.
    (current) =>
      getNodeHtml(current, nodeId) === original
        ? replaceNode(current, nodeId, renderFirstCopy(component, markup))
        : null,
    { invalidMessage: "The component was saved, but the element changed on the frame, so it is not linked." },
  );
  if (next !== null && /\sclass\s*=/i.test(original ?? "")) {
    toast.info(`"${component.name}" keeps the look you see. Hover and screen size styles from this frame's CSS are not in it. Cmd+Z brings the element back.`);
  }
  return true;
};

/** The copy of a known component that holds the element, or null. The picked element by default. */
const pickedCopy = (element: { pageId: string; nodeId: string } | null = useEditorStore.getState().selectedNode) => {
  if (!element) return null;
  const { pageId, nodeId } = element;
  const html = pageHtml(pageId);
  const copy = html === null ? null : findCopy(stampNodeIds(html), nodeId);
  const component = copy && findComponent(copy.componentId);
  return copy?.rootId && component ? { pageId, nodeId, rootId: copy.rootId, copy, component } : null;
};

/** Resolves once no save is in flight. */
const savesSettled = () =>
  new Promise<void>((resolve) => {
    if (useEditorStore.getState().pendingSaveCount === 0) {
      resolve();
      return;
    }
    const unsubscribe = useEditorStore.subscribe((state) => {
      if (state.pendingSaveCount > 0) return;
      unsubscribe();
      resolve();
    });
  });

interface ComponentChangeAnswer {
  component: ProjectComponent;
  /** The version before this one. */
  previous: ComponentVersion | null;
  pageCount: number;
  stale: string[];
  unlinked: string[];
}

const withHistory = (component: ProjectComponent, versions: Array<ComponentVersion | null | undefined>) => ({
  ...component,
  history: versions.filter((version) => version != null),
});

/**
 * A page with a component change rendered into it. A page the poll has not
 * caught up can hold a copy of a version the editor does not have. That page is
 * left as it is, since without the version its copy would come out unlinked.
 * The server has it, and the poll brings the page.
 */
const renderChange = (html: string, component: ReturnType<typeof withHistory>) => {
  const versions = new Set([component.version, ...component.history.map((entry) => entry.version)]);
  const isBehind = listCopies(html).some(
    (copy) => copy.componentId === component.id.toLowerCase() && !versions.has(copy.version),
  );
  return isBehind ? html : syncComponents(html, [component], PAGE_HTML_MAX_CHARS);
};

/** Sends a change to a component and shows it on every page. Null when it failed, which the user is told. */
const changeComponent = async (projectId: string, componentId: string, change: Record<string, unknown>) => {
  const { beginSaving, endSaving } = useEditorStore.getState();
  beginSaving();
  const { savesStarted } = useEditorStore.getState();
  const known = findComponent(componentId.toLowerCase());
  let saved: ComponentChangeAnswer;
  try {
    const response = await fetch(`/api/projects/${projectId}/components/${componentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    });
    const payload = (await response.json().catch(() => null)) as (ComponentChangeAnswer & { error?: string }) | null;
    if (!response.ok || !payload?.component) {
      toast.error(payload?.error ?? "Could not update the copies. Try again.");
      return null;
    }
    saved = payload;
  } catch (error) {
    logger.error("component_update_failed", { projectId, componentId, error });
    toast.error("Could not update the copies. Try again.");
    return null;
  } finally {
    endSaving();
  }

  const state = useEditorStore.getState();
  state.setComponents(
    state.components.map((component) => (component.id === saved.component.id ? saved.component : component)),
  );
  if (saved.stale.length > 0) toast.error(`Not updated: ${saved.stale.join(", ")}. The frame is too large or kept changing.`);
  if (saved.unlinked.length > 0) toast.error(`A copy on ${saved.unlinked.join(", ")} was detached to keep its own text.`);
  // The pages as the server made them. When a save was made meanwhile the poll
  // brings them instead, since that save may not have them yet.
  if (state.pendingSaveCount === 0 && state.savesStarted === savesStarted) {
    const source = withHistory(saved.component, [saved.previous, known]);
    for (const page of state.pages) {
      const html = page.iframeHtml ?? "";
      const next = renderChange(html, source);
      if (next !== html) state.setPageHtml(page.id, next);
    }
  }
  return saved;
};

/** Takes the picked element's text and attributes into the component, and so into every copy. */
export const applyPartToAllCopies = async (projectId: string) => {
  const { selectedNode } = useEditorStore.getState();
  if (!pickedCopy(selectedNode)?.copy.partKey) return;
  // The server has to see the edits already made, or the pages it answers with
  // would lack them. The user can pick something else meanwhile, so the element
  // is read again by its id and not from the selection.
  await savesSettled();
  const picked = pickedCopy(selectedNode);
  if (!picked?.copy.partKey) {
    toast.error("This element changed on the frame. Pick it again.");
    return;
  }
  const { component, copy } = picked;
  const before = new Map(useEditorStore.getState().pages.map((page) => [page.id, page.iframeHtml ?? ""]));
  const saved = await changeComponent(projectId, component.id, { copyHtml: copy.html, partKey: copy.partKey });
  if (!saved || saved.pageCount === 0) return;

  // Cmd+Z covers one browser's edits to a frame. This reached every frame, so it has its own way back.
  const undo = async () => {
    const restored = await changeComponent(projectId, component.id, { restoreVersion: saved.component.version - 1 });
    if (!restored) return;
    // A copy that already had this change of its own looks, to the server, like
    // one that got it from the component, so it was put back too. What the
    // frame held before tells them apart.
    const applied = withHistory(saved.component, [saved.previous, component]);
    const undone = withHistory(restored.component, [restored.previous, saved.previous, component]);
    for (const [pageId, html] of before) {
      const afterApply = renderChange(html, applied);
      const afterUndo = renderChange(afterApply, undone);
      const wanted = renderChange(html, undone);
      // A frame edited since, even while the undo ran, keeps that edit.
      if (wanted === afterUndo || ![afterApply, afterUndo].includes(pageHtml(pageId) ?? "")) continue;
      commitPageEdit(projectId, pageId, () => wanted, { record: false, canRepeat: false });
    }
  };
  toast.success(`Updated "${component.name}" on ${saved.pageCount} ${saved.pageCount === 1 ? "frame" : "frames"}.`, {
    duration: 10_000,
    action: { label: "Undo", onClick: () => void undo() },
  });
};

/** Renders the picked copy again from its component, dropping what was changed in it. */
export const resetCopy = (projectId: string) => {
  const picked = pickedCopy();
  if (!picked) return;
  const { pageId, nodeId, rootId, component } = picked;
  const next = commitPageEdit(
    projectId,
    pageId,
    (html) => replaceNode(html, rootId, renderCopy(component, rootId)),
    { allowLayoutChange: true },
  );
  // The elements inside can get new ids, so a pick that is gone moves to the copy.
  if (next !== null && !findNodeSpan(next, nodeId)) selectNew(pageId, rootId, rootTag(component.html));
};

/** Unlinks the picked copy. It keeps its markup. */
export const detachSelectedCopy = (projectId: string) => {
  const picked = pickedCopy();
  if (picked) commitPageEdit(projectId, picked.pageId, (html) => detachCopy(html, picked.rootId));
};
