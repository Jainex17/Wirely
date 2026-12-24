import { sanitizeIframeHtml } from "@/lib/iframeSecurity";
import { stampNodeIds } from "@/lib/pageNodes";

/**
 * A frame grows to its content, so a page sized to the viewport would grow
 * with it forever. Viewport heights become the device's height in pixels.
 */
export const stabilizeViewportHeightClasses = (
  html: string,
  viewportHeight: number,
) => {
  if (!html) return html;

  const safeViewportHeight = Math.max(1, Math.round(viewportHeight));
  const vhToPx = (value: string) => {
    const parsed = Number.parseFloat(value);
    if (Number.isNaN(parsed)) return `${safeViewportHeight}px`;
    return `${Math.max(1, Math.round((parsed / 100) * safeViewportHeight))}px`;
  };

  return html
    .replace(
      /\bmin-h-(screen|dvh|svh|lvh)\b/g,
      `min-h-[${safeViewportHeight}px]`,
    )
    .replace(/\bh-(screen|dvh|svh|lvh)\b/g, `h-[${safeViewportHeight}px]`)
    .replace(
      /\bmax-h-(screen|dvh|svh|lvh)\b/g,
      `max-h-[${safeViewportHeight}px]`,
    )
    .replace(
      /(min-h|max-h|h)-\[(\d*\.?\d+)(vh|dvh|svh|lvh)\]/g,
      (_match, prefix: string, rawValue: string) =>
        `${prefix}-[${vhToPx(rawValue)}]`,
    );
};

/**
 * A stored page made ready to compile and draw in a canvas frame or a home
 * thumbnail. Ids are stamped before sanitizing, so they match the ones the
 * editor saves when an element is picked, even where the sanitizer drops
 * elements.
 */
export const toCanvasHtml = (html: string, viewportHeight: number) =>
  stabilizeViewportHeightClasses(sanitizeIframeHtml(stampNodeIds(html)), viewportHeight);
