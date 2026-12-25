import { create } from "zustand";

export type PixelTool = "pencil" | "eraser" | "fill" | "pick";

interface PixelToolState {
  tool: PixelTool;
  color: string;
  setTool: (tool: PixelTool) => void;
  /** Picks a color and goes back to a tool that uses it. */
  setColor: (color: string) => void;
}

/** What the pen draws on a sprite. Shared by the bar above the canvas tools and the layer on the frame. */
export const usePixelTool = create<PixelToolState>((set) => ({
  tool: "pencil",
  color: "#1a1c2c",
  setTool: (tool) => set({ tool }),
  setColor: (color) => set((state) => ({ color, tool: state.tool === "fill" ? "fill" : "pencil" })),
}));
