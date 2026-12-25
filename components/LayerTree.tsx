"use client";

import { type DragEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronRight,
  Component,
  Frame,
  Image as ImageIcon,
  MousePointerClick,
  PenTool,
  Square,
  Type,
} from "lucide-react";
import { Eye, EyeOff } from "lucide";
import MorphIcon from "@/components/MorphIcon";
import {
  buildLayerTree,
  findLayerParent,
  type InsertPosition,
  type Layer,
  type LayerKind,
  setNodeHidden,
} from "@/lib/pageTree";
import { ASSET_DRAG_TYPE, parseAssetDrag } from "@/lib/assetDrag";
import { listCopies } from "@/lib/components";
import { stampNodeIds } from "@/lib/pageNodes";
import { cn } from "@/lib/utils";
import { commitPageEdit, insertAsset, moveElement } from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

// The page id is part of the type because dragover can read only the types,
// and a layer may only be dropped on its own page.
const LAYER_DRAG_TYPE = "application/x-wirely-layer";

const KIND_ICONS: Record<LayerKind, typeof Square> = {
  frame: Frame,
  text: Type,
  image: ImageIcon,
  vector: PenTool,
  control: MousePointerClick,
  other: Square,
};

/**
 * One page's elements as a tree, like Figma's layers list, rendered under the
 * page's row in the pages panel. Click a row to pick the element, drag it to
 * reorder or nest it, and use the eye to hide it. Every change goes through
 * `commitPageEdit`, so Cmd+Z takes it back.
 */
export default function LayerTree({
  projectId,
  pageId,
  html,
  baseDepth,
  acceptsImages,
}: {
  projectId: string;
  pageId: string;
  html: string;
  /** False on a vector page, where an <img> cannot go inside the SVG. */
  acceptsImages: boolean;
  /** Tree levels above the page's first layer, for the row indent. */
  baseDepth: number;
}) {
  const selectedNode = useEditorStore((state) => state.selectedNode);
  const layers = useMemo(() => (html ? buildLayerTree(html) : []), [html]);
  const components = useEditorStore((state) => state.components);
  // Stamped like the layers, so the roots' ids match theirs.
  const copies = useMemo(() => listCopies(stampNodeIds(html)), [html]);
  const componentNames = useMemo(() => {
    const names = new Map(components.map((component) => [component.id.toLowerCase(), component.name]));
    return new Map(copies.map((copy) => [copy.rootId, names.get(copy.componentId)]));
  }, [components, copies]);
  // Rows that are open. Every other row is closed, so the tree shows only the
  // top-level layers until something is picked or the user opens a row.
  const [openById, setOpenById] = useState<Record<string, boolean>>({});
  const [drop, setDrop] = useState<{ id: string; position: InsertPosition } | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const dragType = `${LAYER_DRAG_TYPE}-${pageId}`;

  const selectedId = selectedNode && selectedNode.pageId === pageId ? selectedNode.nodeId : null;

  // A newly picked element opens its own row and the rows above it, and
  // closes every other row, so the tree shows only the path to the pick. The
  // user can still open or close rows after. Adjusted during render, not in
  // an effect.
  const [revealedId, setRevealedId] = useState<string | null>(null);
  if (selectedId && selectedId !== revealedId) {
    setRevealedId(selectedId);
    const path = [selectedId];
    for (let parent = findLayerParent(layers, selectedId); parent; parent = findLayerParent(layers, parent)) {
      path.push(parent);
    }
    setOpenById(Object.fromEntries(path.map((id) => [id, true])));
  }

  useEffect(() => {
    if (selectedId) rowRefs.current.get(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId, openById]);

  const isOpen = (layer: Layer) => openById[layer.id] === true;

  const toggle = (layer: Layer) =>
    setOpenById((current) => ({ ...current, [layer.id]: !isOpen(layer) }));

  const rows: Array<{ layer: Layer; depth: number }> = [];
  const collect = (list: Layer[], depth: number) => {
    for (const layer of list) {
      rows.push({ layer, depth });
      if (layer.children.length > 0 && isOpen(layer)) collect(layer.children, depth + 1);
    }
  };
  collect(layers, 0);

  const indent = (depth: number) => 6 + (baseDepth + depth) * 12;

  const select = (layer: Layer) => {
    const { setFocusedPage, setSelectedNode } = useEditorStore.getState();
    setFocusedPage(pageId);
    setSelectedNode({ pageId, nodeId: layer.id, tag: layer.tag, color: null, background: null });
  };

  const dropPosition = (event: DragEvent<HTMLDivElement>, layer: Layer): InsertPosition => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    if (ratio < 0.3) return "before";
    if (ratio > 0.7) return "after";
    return layer.kind === "image" || layer.kind === "vector" ? "after" : "inside";
  };

  if (rows.length === 0) {
    return (
      <p className="ml-1.5 mr-1 py-1 text-xs text-muted-foreground" style={{ paddingLeft: indent(0) + 20 }}>
        No elements yet
      </p>
    );
  }

  return (
    <div role="group">
      {rows.map(({ layer, depth }) => {
        const componentName = componentNames.get(layer.id);
        const Icon = componentName ? Component : KIND_ICONS[layer.kind];
        const isSelected = layer.id === selectedId;
        const dropHere = drop?.id === layer.id ? drop.position : null;
        return (
          <div
            key={layer.id}
            ref={(element) => {
              if (element) rowRefs.current.set(layer.id, element);
              else rowRefs.current.delete(layer.id);
            }}
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={layer.children.length > 0 ? isOpen(layer) : undefined}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(dragType, layer.id);
              event.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(event) => {
              const types = event.dataTransfer.types;
              if (!types.includes(dragType) && !(acceptsImages && types.includes(ASSET_DRAG_TYPE))) return;
              event.preventDefault();
              event.stopPropagation();
              const position = dropPosition(event, layer);
              setDrop((current) =>
                current?.id === layer.id && current.position === position ? current : { id: layer.id, position },
              );
            }}
            onDragLeave={() => setDrop((current) => (current?.id === layer.id ? null : current))}
            onDrop={(event) => {
              // A project image dragged from the assets folder goes in here.
              const asset = acceptsImages ? parseAssetDrag(event.dataTransfer.getData(ASSET_DRAG_TYPE)) : null;
              if (asset) {
                event.preventDefault();
                event.stopPropagation();
                setDrop(null);
                insertAsset(projectId, pageId, asset, { nodeId: layer.id, position: dropPosition(event, layer) });
                return;
              }
              const draggedId = event.dataTransfer.getData(dragType);
              if (!draggedId) return;
              event.preventDefault();
              event.stopPropagation();
              setDrop(null);
              if (draggedId !== layer.id) {
                moveElement(projectId, pageId, draggedId, layer.id, dropPosition(event, layer));
              }
            }}
            onDragEnd={() => setDrop(null)}
            onClick={() => select(layer)}
            className={cn(
              "group relative ml-1.5 mr-1 flex h-7 cursor-default items-center gap-1.5 rounded-md pr-2 text-xs",
              isSelected
                ? "bg-primary/15 text-foreground"
                : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              layer.hidden && "opacity-50",
              dropHere === "inside" && "ring-1 ring-inset ring-primary",
            )}
            style={{ paddingLeft: indent(depth) }}
          >
            {dropHere === "before" || dropHere === "after" ? (
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute right-0 h-0.5 bg-primary",
                  dropHere === "before" ? "top-0" : "bottom-0",
                )}
                style={{ left: indent(depth) }}
              />
            ) : null}
            {layer.children.length > 0 ? (
              <button
                type="button"
                aria-label={isOpen(layer) ? "Collapse" : "Expand"}
                onClick={(event) => {
                  event.stopPropagation();
                  toggle(layer);
                }}
                className="-ml-0.5 rounded p-0.5 hover:bg-foreground/10"
              >
                <ChevronRight
                  className={cn("h-3 w-3 transition-transform", isOpen(layer) && "rotate-90")}
                />
              </button>
            ) : (
              <span className="w-4 shrink-0" />
            )}
            <Icon className={cn("h-3.5 w-3.5 shrink-0", isSelected && "text-primary")} />
            <span className="min-w-0 flex-1 truncate">{componentName ?? layer.label}</span>
            <button
              type="button"
              aria-label={layer.hidden ? "Show layer" : "Hide layer"}
              onClick={(event) => {
                event.stopPropagation();
                commitPageEdit(projectId, pageId, (source) =>
                  setNodeHidden(source, layer.id, !layer.hidden),
                );
              }}
              className={cn(
                "rounded p-0.5 hover:bg-foreground/10",
                layer.hidden ? "visible" : "invisible group-hover:visible",
              )}
            >
              <MorphIcon icon={layer.hidden ? EyeOff : Eye} className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
