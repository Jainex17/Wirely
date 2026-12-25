"use client";

import dynamic from "next/dynamic";
import { use, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PageDeviceType } from "@/lib/types";
import { useRouter } from "next/navigation";
import type { Message } from "ai";
// The screen order dialog is hidden for now. Re-enable it together with the
// <PrototypeFlowDialog> block and the isPrototypeDialogOpen state below.
import { Brain, History, MessageSquare, SlidersHorizontal, X } from "lucide-react";
import EditorWorkspace from "@/components/EditorWorkspace";
import PagesPanel from "@/components/PagesPanel";
// import PrototypeFlowDialog from "@/components/PrototypeFlowDialog";
import type { UserAccountMenuUser } from "@/components/UserAccountMenu";
import { CanvasZoomControls } from "@/components/CanvasToolbar";
import { FloatingProjectActions, ProjectActionsBar, ProjectChromeContext } from "@/components/ProjectChrome";
import { AccountFooter, PanelToggle, SidePanelTabs } from "@/components/EditorChrome";
import { isUuid, type ProjectComment } from "@/lib/projectComments";
import { Button } from "@/components/ui/button";
import { type ServerPageChanges, useEditorStore } from "@/store/useEditorStore";
import type { WireModelName } from "@/lib/wireModels";
import EditorErrorBoundary from "@/components/EditorErrorBoundary";
import type { CanvasArrangement } from "@/lib/canvasArrangement";
import type { PersistedWireLayout, ProjectTab } from "@/lib/types";
import type { WireConversationModelUsage } from "@/lib/wireConversationModels";
import { whenIdle } from "@/lib/whenIdle";

// The right panel's code, the AI SDK included, loads beside the canvas instead
// of ahead of it. The chat is still in the server's HTML, so it shows at once.
const WirePromptSidebar = dynamic(() => import("@/components/WirePromptSidebar"));
const TailwindCompiler = dynamic(() => import("@/components/TailwindCompiler"));
const loadCommentsPanel = () => import("@/components/CommentsPanel");
const loadActivityPanel = () => import("@/components/ActivityPanel");
const loadMemoryPanel = () => import("@/components/MemoryPanel");
const loadNodeInspector = () => import("@/components/NodeInspector");
// `loading` gives each its own Suspense boundary. Without one, the first open
// suspends the whole editor, and the layout effects that load the project run
// again when it comes back, which puts every page back to how it was on open.
const CommentsPanel = dynamic(loadCommentsPanel, { loading: () => null });
const ActivityPanel = dynamic(loadActivityPanel, { loading: () => null });
const MemoryPanel = dynamic(loadMemoryPanel, { loading: () => null });
const NodeInspector = dynamic(loadNodeInspector, { loading: () => null });

interface WireEditorProps {
  wireId: string;
  sessionUser: UserAccountMenuUser;
  initialProject: {
    projectTitle: string;
    pages: Array<{
      id: string;
      title: string;
      pageHtml: string;
      deviceType: PageDeviceType;
      tabId: string;
    }>;
    tabs: ProjectTab[];
  };
  /** Server time the initial pages were read, the first change cursor. */
  pagesLoadedAt: string;
  /** The last canvas arrangement an agent asked for, applied once over the saved layout. */
  initialArrangement: CanvasArrangement | null;
  initialModelName: WireModelName;
  initialEnabledModelIds: WireModelName[];
  initialMessages: Array<
    Message &
      WireConversationModelUsage & {
        planningSummary?: string | null;
      }
  >;
}

const SIDEBAR_TABS = [
  { id: "chat", label: "Chat", detail: "Ask a model on your key to write or change frames", icon: MessageSquare },
  {
    id: "design",
    label: "Design",
    detail: "Edit the picked element's text, colors, and spacing",
    icon: SlidersHorizontal,
  },
  { id: "memory", label: "Memory", detail: "Context, rules, and tokens every agent reads", icon: Brain },
  { id: "activity", label: "Activity", detail: "Frames added and edited, and comments", icon: History },
] as const;

const getWireLayoutStorageKey = (wireId: string) => `wirely-wire-layout:${wireId}`;

const PAGE_SYNC_INTERVAL_MS = 2_500;
// An open tab with no agent writing would otherwise keep the database awake
// with a query every 2.5 seconds. Once pages stop changing, poll slower.
const PAGE_SYNC_IDLE_INTERVAL_MS = 10_000;
const PAGE_SYNC_IDLE_AFTER_MS = 2 * 60_000;
// Review comments come from other people, slower than an agent writes pages.
const COMMENT_SYNC_INTERVAL_MS = 20_000;
// The user is watching for a change right after they open the comments, or
// after a comment they sent moves. Left like that, the tab goes back to slow.
const COMMENT_SYNC_ACTIVE_INTERVAL_MS = 4_000;
const COMMENT_SYNC_ACTIVE_FOR_MS = 5 * 60_000;

export default function WireEditor({
  wireId,
  sessionUser,
  initialProject,
  pagesLoadedAt,
  initialArrangement,
  initialModelName,
  initialEnabledModelIds,
  initialMessages,
}: WireEditorProps) {
  const router = useRouter();
  const [promptFocusRequestKey, setPromptFocusRequestKey] = useState(0);
  // Collapsing either side panel gives the canvas that width. Each toggle stays
  // on screen while its panel is hidden, so it doubles as the restore button.
  const [isPromptPanelCollapsed, setIsPromptPanelCollapsed] = useState(false);
  const [isPagesPanelCollapsed, setIsPagesPanelCollapsed] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<(typeof SIDEBAR_TABS)[number]["id"]>("chat");
  // const [isPrototypeDialogOpen, setIsPrototypeDialogOpen] = useState(false);
  const hydrateProject = useEditorStore((state) => state.hydrateProject);
  const hydratePageLayout = useEditorStore((state) => state.hydratePageLayout);
  const setFocusedPage = useEditorStore((state) => state.setFocusedPage);
  const applyServerPageChanges = useEditorStore((state) => state.applyServerPageChanges);
  const applyCanvasArrangement = useEditorStore((state) => state.applyCanvasArrangement);
  // The comment tool swaps the sidebar for the project's comments, as Figma does,
  // and opens the sidebar if it was collapsed.
  const isCommentMode = useEditorStore((state) => state.activeTool === "comment");
  const setActiveTool = useEditorStore((state) => state.setActiveTool);
  const isSidebarVisible = !isPromptPanelCollapsed || isCommentMode;
  // Saving indicator hidden for now — restore with the header cloud icon.
  // const isSaving = useEditorStore((state) => state.pendingSaveCount > 0);
  // Edits to one frame are saved one after another, so closing the page now
  // could drop the ones still waiting. The browser asks first.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (useEditorStore.getState().pendingSaveCount > 0) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // The panels a click opens, loaded once the canvas is up so the click does not wait.
  useEffect(
    () =>
      whenIdle(() => {
        for (const load of [loadNodeInspector, loadCommentsPanel, loadMemoryPanel, loadActivityPanel]) {
          load().catch(() => {});
        }
      }),
    [],
  );

  // Layout effects, so the first paint after hydration is the project and not
  // the store's placeholder page.
  useLayoutEffect(() => {
    hydrateProject(
      initialProject.pages.map((page) => ({
        id: page.id,
        title: page.title,
        iframeHtml: page.pageHtml,
        deviceType: page.deviceType,
        tabId: page.tabId,
        sections: [],
      })),
      { tabs: initialProject.tabs },
    );
  }, [hydrateProject, initialProject.pages, initialProject.tabs]);

  useLayoutEffect(() => {
    try {
      const raw = window.localStorage.getItem(getWireLayoutStorageKey(wireId));
      // An empty layout still runs, so a project opened after another one
      // does not keep that project's camera or arrangement.
      hydratePageLayout(raw ? (JSON.parse(raw) as PersistedWireLayout) : {});
    } catch {
      hydratePageLayout({});
    }
    // An agent may have arranged the canvas while this browser was away.
    if (initialArrangement) applyCanvasArrangement(initialArrangement);
  }, [applyCanvasArrangement, hydratePageLayout, initialArrangement, wireId]);

  // The last title the server sent, so only a change made elsewhere is applied.
  const setProjectTitle = use(ProjectChromeContext)?.setProjectTitle;
  const serverTitleRef = useRef(initialProject.projectTitle);

  // An MCP agent writes pages from outside this tab. Polling while the tab is
  // visible shows those writes live without a reload; a hidden tab skips its
  // ticks so it costs no requests. Coming back to the tab polls at once and
  // resets the idle backoff, since the user was likely just prompting.
  useEffect(() => {
    let cursor = pagesLoadedAt;
    let inFlight = false;
    let lastChangeAt = Date.now();
    let timeoutId = 0;
    let isStopped = false;
    // Each schedule() starts a new chain. A tick that finishes after wake()
    // started a newer one ends its own, so only one chain ever runs.
    let chain = 0;

    const poll = async () => {
      if (inFlight || document.visibilityState !== "visible") return;
      const { pendingSaveCount: savesPending, savesStarted: savesBefore } = useEditorStore.getState();
      // The server could read the row before the save lands and answer after,
      // which the check below cannot see. The next tick asks again.
      if (savesPending > 0) return;
      inFlight = true;
      try {
        const response = await fetch(
          `/api/projects/${wireId}/pages?since=${encodeURIComponent(cursor)}`,
          { cache: "no-store" },
        );
        if (!response.ok) return;
        const payload = (await response.json()) as ServerPageChanges & {
          cursor: string;
          projectTitle: string;
          componentsStamp: string;
        };
        // A poll that overlapped a save may carry the page from before it, and
        // applying that would undo the edit. Keep the old cursor then, so the
        // next poll asks for these changes again.
        const { pendingSaveCount, savesStarted } = useEditorStore.getState();
        if (pendingSaveCount > 0 || savesStarted !== savesBefore) return;
        cursor = payload.cursor;
        // A new project gets its title from a model a moment after it opens.
        if (payload.projectTitle !== serverTitleRef.current) {
          serverTitleRef.current = payload.projectTitle;
          setProjectTitle?.(payload.projectTitle);
        }
        if (payload.changed.length > 0) lastChangeAt = Date.now();
        applyServerPageChanges(payload);
        useEditorStore.getState().setComponentsStamp(payload.componentsStamp);
        // After the pages, so an arrangement can place a page the agent just added.
        if (payload.arrangement) applyCanvasArrangement(payload.arrangement);
      } catch {
        // A dropped poll is retried on the next tick.
      } finally {
        inFlight = false;
      }
    };

    const schedule = () => {
      // A poll still in flight at unmount must not start another timer.
      if (isStopped) return;
      const isIdle = Date.now() - lastChangeAt > PAGE_SYNC_IDLE_AFTER_MS;
      const thisChain = ++chain;
      timeoutId = window.setTimeout(
        async () => {
          await poll();
          if (thisChain === chain) schedule();
        },
        isIdle ? PAGE_SYNC_IDLE_INTERVAL_MS : PAGE_SYNC_INTERVAL_MS,
      );
    };

    const wake = () => {
      if (document.visibilityState !== "visible") return;
      lastChangeAt = Date.now();
      window.clearTimeout(timeoutId);
      void poll();
      schedule();
    };

    schedule();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      isStopped = true;
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [applyCanvasArrangement, applyServerPageChanges, pagesLoadedAt, setProjectTitle, wireId]);

  const agentComments = useEditorStore((state) =>
    state.comments
      .filter((comment) => comment.agent && comment.resolvedAt === null)
      .map((comment) => `${comment.id}:${comment.agent}`)
      .join(),
  );
  const isWatchingComments = isCommentMode || agentComments !== "";
  useEffect(() => {
    const startedAt = Date.now();
    let timeoutId = 0;
    let isStopped = false;
    const load = async () => {
      if (document.visibilityState !== "visible") return;
      const before = useEditorStore.getState().comments;
      try {
        const response = await fetch(`/api/projects/${wireId}/comments`, { cache: "no-store" });
        if (!response.ok) return;
        const payload = (await response.json()) as { comments?: ProjectComment[]; isAgentListening?: boolean };
        const state = useEditorStore.getState();
        // A comment added, sent, or resolved while this was out would be undone by it.
        if (isStopped || state.comments !== before) return;
        if (payload.comments) state.setComments(payload.comments);
        state.setAgentListening(payload.isAgentListening ?? false);
      } catch {
        // A dropped load is retried on the next tick.
      }
    };

    const cancelFirstLoad = whenIdle(() => void load());
    const schedule = () => {
      const isActive = isWatchingComments && Date.now() - startedAt < COMMENT_SYNC_ACTIVE_FOR_MS;
      timeoutId = window.setTimeout(
        async () => {
          await load();
          if (!isStopped) schedule();
        },
        isActive ? COMMENT_SYNC_ACTIVE_INTERVAL_MS : COMMENT_SYNC_INTERVAL_MS,
      );
    };
    schedule();
    document.addEventListener("visibilitychange", load);
    return () => {
      isStopped = true;
      cancelFirstLoad();
      window.clearTimeout(timeoutId);
      document.removeEventListener("visibilitychange", load);
    };
  }, [agentComments, isWatchingComments, wireId]);

  // Tells the server what the user picked, so an MCP agent's get_selection can
  // act on "this" without the user copying a link. A picked element wins over
  // the focused page, and a burst of clicks sends only the last one.
  useEffect(() => {
    let timeoutId = 0;
    let lastSent = "";
    const unsubscribe = useEditorStore.subscribe((state) => {
      const pageId = state.selectedNode?.pageId ?? state.focusedPageId;
      const nodeId = state.selectedNode?.nodeId ?? null;
      const key = `${pageId}:${nodeId}`;
      if (!pageId || key === lastSent) return;
      lastSent = key;
      window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => {
        void fetch(`/api/projects/${wireId}/selection`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pageId, nodeId }),
        }).catch(() => undefined);
      }, 400);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timeoutId);
    };
  }, [wireId]);

  // Tells the server which tab this editor shows, so a page an agent adds
  // without naming a tab lands on the canvas the user is watching. Runs after
  // the layout effect above has restored the saved tab.
  useEffect(() => {
    let lastSent = "";
    const send = (tabId: string) => {
      if (tabId === lastSent || !isUuid(tabId)) return;
      lastSent = tabId;
      void fetch(`/api/projects/${wireId}/tabs/${tabId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ opened: true }),
      }).catch(() => undefined);
    };
    const cancelFirstSend = whenIdle(() => send(useEditorStore.getState().activeTabId));
    const unsubscribe = useEditorStore.subscribe((state, previous) => {
      if (state.activeTabId !== previous.activeTabId) send(state.activeTabId);
    });
    return () => {
      cancelFirstSend();
      unsubscribe();
    };
  }, [wireId]);

  // Picking a new element opens its properties, as selecting a layer does in
  // Figma. The chat keeps a chip for it, so a prompt still edits just that element.
  useEffect(
    () =>
      useEditorStore.subscribe((state, previous) => {
        const node = state.selectedNode;
        const before = previous.selectedNode;
        if (node && (node.pageId !== before?.pageId || node.nodeId !== before?.nodeId)) {
          setSidebarTab("design");
        }
      }),
    [],
  );

  const pagesPanel = (
    <PagesPanel
      projectId={wireId}
      isCollapsed={isPagesPanelCollapsed}
      onToggle={() => setIsPagesPanelCollapsed((collapsed) => !collapsed)}
      footer={
        <>
          <AccountFooter user={sessionUser} />
        </>
      }
    />
  );

  // Stable, because Canvas passes it to every memoized page frame.
  const handleEditPage = useCallback(
    (pageId: string) => {
      // The sidebar targets the focused page when the prompt names no other.
      setFocusedPage(pageId);
      setSidebarTab("chat");
      setPromptFocusRequestKey((currentKey) => currentKey + 1);
    },
    [setFocusedPage],
  );

  const promptPanelToggle = (
    <PanelToggle
      side="right"
      name="chat panel"
      isCollapsed={isPromptPanelCollapsed}
      onToggle={() => setIsPromptPanelCollapsed((collapsed) => !collapsed)}
    />
  );

  return (
    <>
      <TailwindCompiler />
      <div className="fixed inset-0 z-[200] hidden items-center justify-center bg-background/85 p-4 backdrop-blur-sm max-[755px]:flex">
        <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-2xl">
          <h2 className="text-lg font-semibold text-foreground">Larger screen required</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Open this page on a tablet or desktop for full editing access.
          </p>
          <div className="mt-5 flex justify-end">
            <Button type="button" onClick={() => router.push("/projects")}>
              Back to projects
            </Button>
          </div>
        </div>
      </div>

      <div className="h-full w-full flex bg-background text-foreground overflow-hidden max-[755px]:hidden">
        {isPagesPanelCollapsed ? null : pagesPanel}
        <EditorErrorBoundary title="Workspace canvas crashed">
          <div className="relative flex-1 min-w-0 bg-background overflow-hidden">
            {isPagesPanelCollapsed ? pagesPanel : null}
            {!isSidebarVisible ? (
              <FloatingProjectActions toggle={promptPanelToggle} zoom={<CanvasZoomControls />} />
            ) : null}
            {/* Saving indicator hidden for now
            {isSaving ? (
              <div
                className="flex h-8 w-8 items-center justify-center rounded-full border border-border bg-muted/70 text-muted-foreground"
                aria-live="polite"
                aria-label="Saving changes"
                title="Saving changes"
              >
                <Cloud className="h-4 w-4 animate-pulse text-foreground/70" />
              </div>
            ) : null}
            */}
            <EditorWorkspace
              sidebarMode="wire"
              projectId={wireId}
              onEditPage={handleEditPage}
            />
          </div>
        </EditorErrorBoundary>
        <EditorErrorBoundary title="Prompt panel crashed">
          {/* Kept mounted while collapsed so an in-flight generation stream
              in the sidebar survives the toggle. */}
          <div
            className={
              !isSidebarVisible
                ? "hidden"
                : "flex w-72 shrink-0 flex-col overflow-hidden border-l border-sidebar-border bg-sidebar"
            }
          >
            <ProjectActionsBar toggle={promptPanelToggle} />
            {isCommentMode ? (
              <div className="flex h-12 shrink-0 items-center justify-between border-b border-sidebar-border pl-3 pr-2">
                <h2 className="text-[13px] font-semibold text-foreground">Comments</h2>
                <div className="flex items-center gap-1">
                  <CanvasZoomControls />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => setActiveTool("select")}
                    aria-label="Close comments (Esc)"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ) : null}
            <div className={isCommentMode ? "hidden" : undefined}>
              <SidePanelTabs
                tabs={SIDEBAR_TABS}
                active={sidebarTab}
                onChange={setSidebarTab}
                end={<CanvasZoomControls />}
              />
            </div>
            {isCommentMode ? (
              <div className="min-h-0 flex-1">
                <CommentsPanel projectId={wireId} />
              </div>
            ) : null}
            <div className={sidebarTab === "chat" && !isCommentMode ? "min-h-0 flex-1" : "hidden"}>
              <WirePromptSidebar
                wireId={wireId}
                initialModelName={initialModelName}
                initialEnabledModelIds={initialEnabledModelIds}
                initialMessages={initialMessages}
                focusRequestKey={promptFocusRequestKey}
              />
            </div>
            {sidebarTab === "design" && !isCommentMode ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <NodeInspector projectId={wireId} variant="panel" />
              </div>
            ) : null}
            {sidebarTab === "memory" && !isCommentMode ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <MemoryPanel projectId={wireId} />
              </div>
            ) : null}
            {sidebarTab === "activity" && !isCommentMode ? (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <ActivityPanel projectId={wireId} />
              </div>
            ) : null}
          </div>
        </EditorErrorBoundary>
      </div>

      {/* Prototype flow hidden for now
      <PrototypeFlowDialog
        wireId={wireId}
        projectTitle={initialProject.projectTitle}
        open={isPrototypeDialogOpen}
        onOpenChange={setIsPrototypeDialogOpen}
      />
      */}
    </>
  );
}
