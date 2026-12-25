"use client";

import React from "react";
import { scaleFromZoom } from "@/lib/canvasScene";
import {
  connectedCells,
  lineCells,
  listPixelColors,
  MAX_PIXEL_COLORS,
  type PixelGrid,
  readPixelGrid,
  writePixelGrid,
} from "@/lib/pixelArt";
import { toast } from "@/components/ui/sonner";
import { usePixelTool } from "@/store/pixelTool";
import { useEditorStore } from "@/store/useEditorStore";

// Grid lines closer together than this on screen would hide the drawing.
const MIN_LINE_GAP = 6;

interface PixelEditLayerProps {
  pageId: string;
  grid: PixelGrid;
  width: number;
  height: number;
  /** Applies an edit to the page's current HTML. Null when it could not. */
  onCommit: (edit: (html: string) => string | null) => string | null;
}

/**
 * The pen on a sprite. It covers the frame with its own drawing of the grid on
 * a checkerboard, so erased pixels show as transparent while the page under it
 * is unchanged. A stroke is held here until the pointer lifts, then saved as
 * one edit and one undo step. Only the cells it touched change, so pixels an
 * agent drew meanwhile stay, see `persistPixels` in store/pageEdits.ts.
 */
export default function PixelEditLayer({ pageId, grid, width, height, onCommit }: PixelEditLayerProps) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const strokeRef = React.useRef<{ cells: Map<number, string | null>; last: { x: number; y: number }; pointerId: number } | null>(null);
  const showLines = useEditorStore((state) => (width / grid.width) * scaleFromZoom(state.camera.zoom) >= MIN_LINE_GAP);

  const paint = React.useCallback(() => {
    const context = canvasRef.current?.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, grid.width, grid.height);
    for (const [index, stored] of grid.cells.entries()) {
      const drawn = strokeRef.current?.cells.get(index);
      const color = drawn === undefined ? stored : drawn;
      if (!color) continue;
      context.fillStyle = color;
      context.fillRect(index % grid.width, Math.floor(index / grid.width), 1, 1);
    }
  }, [grid]);

  React.useLayoutEffect(paint, [paint]);

  const toCell = (event: React.PointerEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.floor(((event.clientX - rect.left) / rect.width) * grid.width),
      y: Math.floor(((event.clientY - rect.top) / rect.height) * grid.height),
    };
  };
  const isInside = ({ x, y }: { x: number; y: number }) => x >= 0 && y >= 0 && x < grid.width && y < grid.height;

  const save = (cells: Map<number, string | null>) => {
    onCommit((html) => {
      const current = readPixelGrid(html);
      // Cells are counted along the grid they were drawn on.
      if (current?.width !== grid.width || current.height !== grid.height) return null;
      for (const [index, color] of cells) current.cells[index] = color;
      return writePixelGrid(html, current);
    });
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // A second finger must not end the first one's stroke.
    if (strokeRef.current) return;
    useEditorStore.getState().setFocusedPage(pageId);
    const at = toCell(event);
    if (!isInside(at)) return;
    const index = at.y * grid.width + at.x;
    const { tool, color, setColor } = usePixelTool.getState();
    if (tool === "pick" || event.altKey) {
      const picked = grid.cells[index];
      if (picked) setColor(picked);
      return;
    }
    const colors = listPixelColors(grid);
    if (tool !== "eraser" && !colors.includes(color) && colors.length >= MAX_PIXEL_COLORS) {
      toast.error(`A sprite can have ${MAX_PIXEL_COLORS} colors. Use one it already has.`);
      return;
    }
    if (tool === "fill") {
      if (grid.cells[index] !== color) save(new Map(connectedCells(grid, index).map((cell) => [cell, color])));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    strokeRef.current = { cells: new Map([[index, tool === "eraser" ? null : color]]), last: at, pointerId: event.pointerId };
    paint();
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const stroke = strokeRef.current;
    if (stroke?.pointerId !== event.pointerId) return;
    const at = toCell(event);
    if (at.x === stroke.last.x && at.y === stroke.last.y) return;
    const [ink] = stroke.cells.values();
    for (const cell of lineCells(stroke.last, at)) {
      if (isInside(cell)) stroke.cells.set(cell.y * grid.width + cell.x, ink);
    }
    stroke.last = at;
    paint();
  };

  const endStroke = () => {
    const stroke = strokeRef.current;
    if (!stroke) return;
    if ([...stroke.cells].some(([index, color]) => grid.cells[index] !== color)) save(stroke.cells);
    // Saving updates the grid right away. When it could not, this puts the old drawing back.
    strokeRef.current = null;
    paint();
  };

  const handlePointerEnd = (event: React.PointerEvent) => {
    if (strokeRef.current?.pointerId === event.pointerId) endStroke();
  };

  // Space and the tool keys take this layer away mid-stroke. What was drawn is kept.
  const endStrokeRef = React.useRef(endStroke);
  React.useEffect(() => {
    endStrokeRef.current = endStroke;
  });
  React.useEffect(() => () => endStrokeRef.current(), []);

  const cell = width / grid.width;
  return (
    <div
      data-pixel-editor
      className="absolute left-0 top-0 z-20 touch-none cursor-crosshair"
      style={{
        width,
        height,
        backgroundColor: "#ffffff",
        backgroundImage: "repeating-conic-gradient(#e2e2e2 0% 25%, transparent 0% 50%)",
        backgroundSize: `${cell * 2}px ${cell * 2}px`,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      <canvas
        ref={canvasRef}
        width={grid.width}
        height={grid.height}
        className="block h-full w-full"
        style={{ imageRendering: "pixelated" }}
      />
      {showLines ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage:
              "linear-gradient(to right, rgb(0 0 0 / 0.14) var(--line), transparent var(--line)), linear-gradient(to bottom, rgb(0 0 0 / 0.14) var(--line), transparent var(--line))",
            backgroundSize: `${cell}px ${cell}px`,
            ["--line" as string]: "calc(1px * var(--canvas-inverse-zoom, 1))",
          }}
        />
      ) : null}
    </div>
  );
}
