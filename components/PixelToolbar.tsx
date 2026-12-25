"use client";

import { memo } from "react";
import { Eraser, PaintBucket, Pencil, Pipette } from "lucide-react";
import { ToolbarDivider, ToolButton } from "@/components/EditorChrome";
import { listPixelColors, readPixelGrid } from "@/lib/pixelArt";
import { cn } from "@/lib/utils";
import { type PixelTool, usePixelTool } from "@/store/pixelTool";

const TOOLS: Array<{ tool: PixelTool; label: string; detail: string; icon: typeof Pencil }> = [
  { tool: "pencil", label: "Pencil", detail: "Draw pixels. Alt-click picks a color.", icon: Pencil },
  { tool: "eraser", label: "Eraser", detail: "Make pixels transparent", icon: Eraser },
  { tool: "fill", label: "Fill", detail: "Fill an area of one color", icon: PaintBucket },
  { tool: "pick", label: "Pick color", detail: "Take the color of a pixel", icon: Pipette },
];

// A small set that reads well at any size, so a blank sprite has something to
// start with: Sweetie 16 by GrafxKid.
const STARTER_COLORS = [
  "#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070", "#38b764", "#257179",
  "#29366f", "#3b5dc9", "#41a6f6", "#73eff7", "#f4f4f4", "#94b0c2", "#566c86", "#333c57",
];

/**
 * The pixel tools and colors, at the top of the canvas while the pen is on a
 * sprite, where they do not cover a frame fitted to the view. Memoized because the canvas re-renders on every pan frame.
 */
export default memo(function PixelToolbar({ html }: { html: string }) {
  const { tool, color, setTool, setColor } = usePixelTool();
  const grid = readPixelGrid(html);
  if (!grid) return null;
  const colors = [...new Set([...listPixelColors(grid), ...STARTER_COLORS])];
  return (
    <div
      role="toolbar"
      aria-label="Pixel art"
      className="absolute top-3 left-1/2 z-20 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-sidebar p-1 shadow-xl"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex shrink-0 gap-1">
        {TOOLS.map(({ tool: value, label, detail, icon: Icon }) => (
          <ToolButton key={value} label={label} detail={detail} isActive={tool === value} onClick={() => setTool(value)}>
            <Icon className="h-4 w-4" />
          </ToolButton>
        ))}
      </div>
      <ToolbarDivider />
      <label
        data-tip="Choose any color"
        className="relative mx-1 h-6 w-6 shrink-0 cursor-pointer rounded-md ring-1 ring-foreground/30"
        style={{ backgroundColor: color }}
      >
        <input
          type="color"
          value={color}
          aria-label="Choose any color"
          onChange={(event) => setColor(event.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
      <div className="flex max-h-14 max-w-[22rem] flex-wrap gap-1 overflow-y-auto p-1">
        {colors.map((value) => (
          <button
            key={value}
            type="button"
            aria-label={`Color ${value}`}
            aria-pressed={value === color}
            onClick={() => setColor(value)}
            className={cn(
              "h-5 w-5 rounded ring-1 ring-foreground/20",
              value === color && "ring-2 ring-sky-500",
            )}
            style={{ backgroundColor: value }}
          />
        ))}
      </div>
    </div>
  );
});
