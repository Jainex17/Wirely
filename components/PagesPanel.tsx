"use client";

import { type DragEvent, type ReactNode, useMemo, useState } from "react";
import {
  ChevronRight,
  Copy,
  Frame,
  Image as ImageIcon,
  Monitor,
  PenTool,
  Search,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import AssetsFolder from "@/components/AssetsFolder";
import CanvasTabs from "@/components/CanvasTabs";
import ComponentsFolder from "@/components/ComponentsFolder";
import { PanelToggle } from "@/components/EditorChrome";
import { FloatingProjectHeader, ProjectHeader } from "@/components/ProjectChrome";
import LayerTree from "@/components/LayerTree";
import { useProjectComponents } from "@/hooks/useProjectComponents";
import { cn } from "@/lib/utils";
import { ASSET_DRAG_TYPE, parseAssetDrag } from "@/lib/assetDrag";
import { matchesPageSearch } from "@/lib/pageSearch";
import { insertAsset, runElementAction } from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

const PAGE_DRAG_TYPE = "application/x-wirely-page";

const DEVICE_LABELS = {
  desktop: "Desktop frame",
  mobile: "Mobile frame",
  vector: "Vector frame",
  graphic: "Graphic",
} as const;
const DEVICE_ICONS = { desktop: Monitor, mobile: Smartphone, vector: PenTool, graphic: ImageIcon } as const;

interface PagesPanelProps {
  projectId: string;
  isCollapsed: boolean;
  onToggle: () => void;
  footer: ReactNode;
}

/**
 * The editor's left column: the project's tabs, then one tree of every page
 * on the open tab with each page's layers nested under it, and the account
 * menu. Clicking a page pans
 * the canvas to it at the current zoom; dragging it onto a group moves it in or
 * out. A page's layers open while an element on it is picked. The search in
 * its header narrows the tree to matching pages, inside their groups.
 * Collapsed, the column shrinks to its project header, floating over the
 * canvas corner.
 */
export default function PagesPanel({
  projectId,
  isCollapsed,
  onToggle,
  footer,
}: PagesPanelProps) {
  const components = useProjectComponents(projectId);
  const {
    allPages,
    allPageGroups,
    activeTabId,
    focusedPageId,
    focusRequestCount,
    selectedNode,
    selectedPageIds,
    focusPage,
    focusPages,
    setFocusedPage,
    setSelectedPageIds,
    toggleSelectedPages,
    movePageToGroup,
  } = useEditorStore(
    useShallow((state) => ({
      allPages: state.pages,
      allPageGroups: state.pageGroups,
      activeTabId: state.activeTabId,
      focusedPageId: state.focusedPageId,
      focusRequestCount: state.focusRequestCount,
      selectedNode: state.selectedNode,
      selectedPageIds: state.selectedPageIds,
      focusPage: state.focusPage,
      focusPages: state.focusPages,
      setFocusedPage: state.setFocusedPage,
      setSelectedPageIds: state.setSelectedPageIds,
      toggleSelectedPages: state.toggleSelectedPages,
      movePageToGroup: state.movePageToGroup,
    })),
  );
  // The panel lists the open tab, as the canvas shows it. A group's pages
  // share one tab, so a group is on the tab its first page is on.
  const pages = useMemo(
    () => allPages.filter((page) => page.tabId === activeTabId),
    [activeTabId, allPages],
  );
  const pageGroups = useMemo(
    () => allPageGroups.filter((group) => pages.some((page) => group.pageIds.includes(page.id))),
    [allPageGroups, pages],
  );
  // Pages the user opened or closed with the chevron. The rest are open only
  // while an element on them is picked.
  const [openByPageId, setOpenByPageId] = useState<Record<string, boolean>>({});
  const selectedPageId = selectedNode?.pageId ?? null;
  const isPageOpen = (pageId: string) => openByPageId[pageId] ?? pageId === selectedPageId;
  // When the pick moves to another page or clears, the page it left and the
  // page it reached drop their chevron choice, so picking opens the tree and
  // deselecting closes it.
  const [revealedPageId, setRevealedPageId] = useState<string | null>(null);
  if (selectedPageId !== revealedPageId) {
    setRevealedPageId(selectedPageId);
    const next = { ...openByPageId };
    if (revealedPageId) delete next[revealedPageId];
    if (selectedPageId) delete next[selectedPageId];
    setOpenByPageId(next);
  }
  const selectedPage = pages.find((page) => page.id === selectedPageId);
  // Groups start closed. One opens with its chevron, or on each focus request
  // that lands on a page inside it, even a page that already had focus.
  const [openGroupIds, setOpenGroupIds] = useState<string[]>([]);
  const [seenFocusRequestCount, setSeenFocusRequestCount] = useState(focusRequestCount);
  if (focusRequestCount !== seenFocusRequestCount) {
    setSeenFocusRequestCount(focusRequestCount);
    const focusedGroup = pageGroups.find((group) => focusedPageId && group.pageIds.includes(focusedPageId));
    if (focusedGroup && !openGroupIds.includes(focusedGroup.id)) {
      setOpenGroupIds([...openGroupIds, focusedGroup.id]);
    }
  }
  const groupedPageIds = new Set(pageGroups.flatMap((group) => group.pageIds));
  // Null while the search is closed. Open, it filters the tree as you type.
  const [search, setSearch] = useState<string | null>(null);
  const query = search?.trim() ?? "";
  const isSearching = query !== "";
  const visiblePages = isSearching
    ? pages.filter((page) =>
        matchesPageSearch(query, page.title, pageGroups.find((group) => group.pageIds.includes(page.id))?.name),
      )
    : pages;
  const visibleGroups = pageGroups
    .map((group) => ({ group, groupPages: visiblePages.filter((page) => group.pageIds.includes(page.id)) }))
    .filter(({ groupPages }) => !isSearching || groupPages.length > 0);
  const ungroupedPages = visiblePages.filter((page) => !groupedPageIds.has(page.id));
  // In the order the tree lists them, so Enter goes to the top row.
  const firstMatch = [...visibleGroups.flatMap(({ groupPages }) => groupPages), ...ungroupedPages][0];
  // Rows drag with native drag and drop: drop a page on a group to move it in,
  // or on the ungrouped list to move it out. `undefined` means no drop target.
  const [dropGroupId, setDropGroupId] = useState<string | null | undefined>(undefined);

  const dropTargetProps = (groupId: string | null) => ({
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(PAGE_DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      setDropGroupId(groupId);
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropGroupId(undefined);
    },
    onDrop: (event: DragEvent) => {
      const pageId = event.dataTransfer.getData(PAGE_DRAG_TYPE);
      if (!pageId) return;
      event.preventDefault();
      event.stopPropagation();
      setDropGroupId(undefined);
      movePageToGroup(pageId, groupId);
    },
  });

  // Rows highlight the selection. With nothing selected, the focused page
  // takes the highlight, so the panel still shows which page the chat edits.
  const highlightedPageIds =
    selectedPageIds.length > 0 ? selectedPageIds : focusedPageId ? [focusedPageId] : [];

  const renderPage = (page: (typeof pages)[number], depth: number) => {
    const Icon = DEVICE_ICONS[page.deviceType ?? "desktop"];
    const isHighlighted = highlightedPageIds.includes(page.id);
    const isOpen = isPageOpen(page.id);
    return (
      <div key={page.id}>
        <div
          role="treeitem"
          aria-selected={isHighlighted}
          aria-expanded={isOpen}
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(PAGE_DRAG_TYPE, page.id);
            event.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setDropGroupId(undefined)}
          // A project image dropped on a page row goes at the end of the page.
          onDragOver={(event) => {
            if (page.deviceType === "vector" || !event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onDrop={(event) => {
            const asset = page.deviceType === "vector" ? null : parseAssetDrag(event.dataTransfer.getData(ASSET_DRAG_TYPE));
            if (!asset) return;
            event.preventDefault();
            event.stopPropagation();
            insertAsset(projectId, page.id, asset, "end");
          }}
          // Shift-click picks pages without moving the camera, so the canvas
          // stays where the user is building the selection.
          onClick={(event) => {
            if (event.shiftKey) {
              if (!selectedPageIds.includes(page.id)) setFocusedPage(page.id);
              toggleSelectedPages([page.id]);
              return;
            }
            setSelectedPageIds([page.id]);
            focusPage(page.id);
          }}
          data-tip={page.title}
          data-tip-detail={`${DEVICE_LABELS[page.deviceType ?? "desktop"]}. Click to go to it, Shift-click to add it to the selection, drag it onto a group to move it.`}
          className={cn(
            "ml-1.5 mr-1 flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-xs font-medium transition-colors",
            isHighlighted
              ? "text-foreground"
              : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
            isHighlighted && selectedNode?.pageId !== page.id && "bg-primary/15",
          )}
          style={{ paddingLeft: 6 + depth * 12 }}
        >
          <button
            type="button"
            aria-label={isOpen ? `Hide layers of ${page.title}` : `Show layers of ${page.title}`}
            onClick={(event) => {
              event.stopPropagation();
              setOpenByPageId((current) => ({ ...current, [page.id]: !isOpen }));
            }}
            className="-ml-0.5 rounded p-0.5 hover:bg-foreground/10"
          >
            <ChevronRight className={cn("h-3 w-3 transition-transform", isOpen && "rotate-90")} />
          </button>
          <Icon className={cn("h-3.5 w-3.5 shrink-0", isHighlighted && "text-primary")} />
          <span className="truncate">{page.title}</span>
        </div>
        {isOpen ? (
          <LayerTree
            projectId={projectId}
            pageId={page.id}
            html={page.iframeHtml ?? ""}
            baseDepth={depth + 1}
            acceptsImages={page.deviceType !== "vector"}
          />
        ) : null}
      </div>
    );
  };

  const toggle = <PanelToggle side="left" name="layers panel" isCollapsed={isCollapsed} onToggle={onToggle} />;

  if (isCollapsed) return <FloatingProjectHeader end={toggle} />;

  return (
    <aside className="flex w-60 shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar">
      <ProjectHeader end={toggle} />
      <CanvasTabs projectId={projectId} />
      <div className="flex h-9 shrink-0 items-center gap-1 pl-4 pr-1.5">
        {search !== null ? (
          <div className="-ml-2.5 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-foreground/5 pl-2 pr-0.5 ring-1 ring-inset ring-primary/50">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              // An empty field closes when focus leaves, so a stray click
              // does not leave it open.
              onBlur={() => {
                if (!query) setSearch(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  // Stops here, or the canvas would also clear the page selection.
                  event.stopPropagation();
                  setSearch(null);
                }
                if (event.key === "Enter" && isSearching && firstMatch) {
                  setSelectedPageIds([firstMatch.id]);
                  focusPage(firstMatch.id);
                }
              }}
              placeholder="Search layers"
              aria-label="Search layers"
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {isSearching ? (
              <span className="text-[11px] tabular-nums text-muted-foreground">{visiblePages.length}</span>
            ) : null}
            <button
              type="button"
              aria-label="Close search"
              // Keeps the field's focus, so its blur does not close it first.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setSearch(null)}
              className="rounded p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <>
            <span className="text-[11px] font-semibold text-foreground">Layers</span>
            <span className="text-[11px] tabular-nums text-muted-foreground">{pages.length}</span>
            <div className="ml-auto flex items-center">
              {selectedNode ? (
                <div className="mr-1 flex items-center border-r border-sidebar-border pr-1">
                  <HeaderButton label="Duplicate element (Cmd+D)" detail="Places a copy right after it" onClick={() => runElementAction(projectId, "duplicate")}>
                    <Copy className="h-3.5 w-3.5" />
                  </HeaderButton>
                  <HeaderButton
                    label="Wrap in frame (Cmd+Alt+G)"
                    detail="Puts the element inside a new div"
                    onClick={() => runElementAction(projectId, "wrap")}
                  >
                    <Frame className="h-3.5 w-3.5" />
                  </HeaderButton>
                  <HeaderButton label="Delete element (Delete)" detail="Cmd+Z brings it back" onClick={() => runElementAction(projectId, "delete")}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </HeaderButton>
                </div>
              ) : null}
              <HeaderButton label="Search layers" detail="Find a frame by its title or its group's name" onClick={() => setSearch("")}>
                <Search className="h-3.5 w-3.5" />
              </HeaderButton>
            </div>
          </>
        )}
      </div>
      {/* select-none, or a shift-click would also select the row text. */}
      <nav
        role="tree"
        aria-label="Layers"
        aria-multiselectable
        className="flex min-h-0 flex-1 select-none flex-col overflow-y-auto pb-2"
      >
        {/* While an element is picked, the list narrows to its page so its layers
            have the room. Deselecting brings every page and group back. */}
        {selectedPage && !isSearching ? (
          renderPage(selectedPage, 0)
        ) : (
          <>
          {visibleGroups.map(({ group, groupPages }) => {
            // A search opens every group with a match, so the matches show.
            const isGroupOpen = isSearching || openGroupIds.includes(group.id);
            // A closed group takes the highlight of the pages inside it, so the
            // selection stays visible without opening it.
            const isGroupHighlighted =
              group.pageIds.every((pageId) => selectedPageIds.includes(pageId)) ||
              (!isGroupOpen && group.pageIds.some((pageId) => highlightedPageIds.includes(pageId)));
            return (
              <div
                key={group.id}
                {...dropTargetProps(group.id)}
                className={cn(dropGroupId === group.id && "bg-primary/10 ring-1 ring-inset ring-primary/40")}
              >
                <div
                  role="treeitem"
                  aria-selected={isGroupHighlighted}
                  aria-expanded={isGroupOpen}
                  className={cn(
                    "ml-1.5 mr-1 flex h-7 items-center gap-1.5 rounded-md pl-1.5 text-xs font-medium text-foreground transition-colors",
                    isGroupHighlighted ? "bg-primary/15" : "hover:bg-foreground/5",
                  )}
                >
                  <button
                    type="button"
                    aria-label={isGroupOpen ? `Hide frames of ${group.name}` : `Show frames of ${group.name}`}
                    // A search shows every group with a match open, and a
                    // toggle then would only change what shows after it.
                    disabled={isSearching}
                    onClick={(event) => {
                      event.stopPropagation();
                      setOpenGroupIds(
                        isGroupOpen
                          ? openGroupIds.filter((groupId) => groupId !== group.id)
                          : [...openGroupIds, group.id],
                      );
                    }}
                    className="-ml-0.5 rounded p-0.5 enabled:hover:bg-foreground/10"
                  >
                    <ChevronRight className={cn("h-3 w-3 transition-transform", isGroupOpen && "rotate-90")} />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      if (event.shiftKey) {
                        toggleSelectedPages(group.pageIds);
                        return;
                      }
                      setSelectedPageIds(group.pageIds);
                      focusPages(group.pageIds);
                    }}
                    data-tip={group.name}
                    data-tip-detail={`${group.pageIds.length} frames. Click to fit them in view, Shift-click to add them to the selection.`}
                    className="flex h-full min-w-0 flex-1 cursor-default items-center gap-1.5 pr-2 text-left"
                  >
                    <SectionIcon className={cn("h-3.5 w-3.5 shrink-0", isGroupHighlighted ? "text-primary" : "text-muted-foreground")} />
                    <span className="truncate">{group.name}</span>
                  </button>
                </div>
                {isGroupOpen ? groupPages.map((page) => renderPage(page, 1)) : null}
              </div>
            );
          })}
          <div
            {...dropTargetProps(null)}
            className={cn("flex-1", dropGroupId === null && "bg-primary/10")}
          >
            {ungroupedPages.map((page) => renderPage(page, 0))}
            {isSearching && visiblePages.length === 0 ? (
              <p className="px-4 py-3 text-xs text-muted-foreground">{`No frames match "${query}".`}</p>
            ) : null}
          </div>
          </>
        )}
      </nav>
      <ComponentsFolder projectId={projectId} status={components.status} copyCounts={components.copyCounts} />
      <AssetsFolder projectId={projectId} />
      {footer}
    </aside>
  );
}

/**
 * A group's icon: a box with a tab in its corner, the way Figma marks a
 * section, so a group reads apart from a page. Lucide has no such glyph, so
 * this draws one in its stroke style.
 */
function SectionIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h7V3" />
    </svg>
  );
}

function HeaderButton({
  label,
  detail,
  onClick,
  children,
}: {
  label: string;
  detail: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      data-tip-detail={detail}
      className="rounded p-1 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
    >
      {children}
    </button>
  );
}
