"use client";

import { Grid2x2, Image as ImageIcon, Plus } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { blankGraphicHtml, GRAPHIC_PRESETS } from "@/lib/graphicFrame";
import { createPixelGrid, pixelGridToHtml } from "@/lib/pixelArt";
import { createFrame } from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

const SPRITE_SIDES = [16, 32, 64];

/** Makes a blank sprite or social post by hand. Screens come from an agent or Import. */
export default function NewFrameMenu({ projectId }: { projectId: string }) {
  const newSprite = async (side: number) => {
    const page = await createFrame(projectId, {
      title: "Pixel art",
      deviceType: "vector",
      htmlContent: pixelGridToHtml(createPixelGrid(side, side)),
    });
    if (!page) return;
    useEditorStore.getState().focusPage(page.id);
    // The pen draws pixels on a sprite, so the user can start right away.
    useEditorStore.getState().setActiveTool("pen");
  };

  const newGraphic = async (preset: (typeof GRAPHIC_PRESETS)[number]) => {
    const page = await createFrame(projectId, {
      title: preset.name,
      deviceType: "graphic",
      htmlContent: blankGraphicHtml(preset),
    });
    if (page) useEditorStore.getState().focusPage(page.id);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="New frame"
        data-tip="New"
        data-tip-detail="Start a blank sprite or social post"
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground data-[state=open]:bg-foreground/10"
      >
        <Plus className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-56">
        <DropdownMenuLabel className="text-xs text-muted-foreground">Pixel art</DropdownMenuLabel>
        {SPRITE_SIDES.map((side) => (
          <DropdownMenuItem key={side} onSelect={() => void newSprite(side)}>
            <Grid2x2 />
            {side} × {side}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs text-muted-foreground">Social and graphics</DropdownMenuLabel>
        {GRAPHIC_PRESETS.map((preset) => (
          <DropdownMenuItem key={preset.name} onSelect={() => void newGraphic(preset)}>
            <ImageIcon />
            {preset.name}
            <DropdownMenuShortcut className="tracking-normal">
              {preset.width} × {preset.height}
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
