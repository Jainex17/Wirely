import type { PixelGrid } from "@/lib/pixelArt";

/**
 * A sprite as a PNG with `scale` image pixels per cell and a transparent
 * background, which the server's page render does not have. Client only.
 */
export const pixelGridToPng = async (grid: PixelGrid, scale: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = grid.width * scale;
  canvas.height = grid.height * scale;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot draw the image.");
  for (const [index, color] of grid.cells.entries()) {
    if (!color) continue;
    context.fillStyle = color;
    context.fillRect((index % grid.width) * scale, Math.floor(index / grid.width) * scale, scale, scale);
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("This browser cannot draw the image.");
  return blob;
};
