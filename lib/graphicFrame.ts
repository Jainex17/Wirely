/**
 * Graphic pages: HTML at a fixed size, such as a social post, a story, or a
 * link card. The size lives in one <style> in the page, which also holds the
 * page to it, so the canvas, the share page, thumbnails, and exports agree and
 * a copy or an old version keeps its size. A design that runs over is cut off
 * at the edge, as the posted image would be.
 */

export interface GraphicSize {
  width: number;
  height: number;
}

export const MIN_GRAPHIC_SIDE = 16;
export const MAX_GRAPHIC_SIDE = 4096;
const DEFAULT_SIZE: GraphicSize = { width: 1080, height: 1080 };

/** The sizes the New menu offers. */
export const GRAPHIC_PRESETS = [
  { name: "Instagram post", width: 1080, height: 1350 },
  { name: "Square post", width: 1080, height: 1080 },
  { name: "Story", width: 1080, height: 1920 },
  { name: "X post", width: 1600, height: 900 },
  { name: "Link card", width: 1200, height: 630 },
  { name: "YouTube thumbnail", width: 1280, height: 720 },
] as const satisfies ReadonlyArray<GraphicSize & { name: string }>;

const SIZE_STYLE = /<style data-wirely-frame="(\d{2,4})x(\d{2,4})"[^>]*>[\s\S]*?<\/style>/i;

const clampSide = (value: number) => Math.min(MAX_GRAPHIC_SIDE, Math.max(MIN_GRAPHIC_SIDE, Math.round(value)));

/** The size written in the page, or null when it has none. */
export const findGraphicSize = (html: string): GraphicSize | null => {
  const match = SIZE_STYLE.exec(html);
  return match ? { width: clampSide(Number(match[1])), height: clampSide(Number(match[2])) } : null;
};

export const readGraphicSize = (html: string) => findGraphicSize(html) ?? DEFAULT_SIZE;

/** Removes the size, for a page that becomes a screen. */
export const clearGraphicSize = (html: string) => html.replace(new RegExp(SIZE_STYLE.source, "gi"), "");

/** Writes the size into the page, replacing the one it had. */
export const setGraphicSize = (html: string, size: GraphicSize) => {
  const width = clampSide(size.width);
  const height = clampSide(size.height);
  const page = clearGraphicSize(html);
  // !important, since the page's own body rules often set a height or a margin.
  const box = `box-sizing:border-box!important;width:${width}px!important;min-width:0!important;max-width:none!important;height:${height}px!important;min-height:0!important;max-height:none!important;margin:0!important;overflow:visible!important`;
  // Paint containment cuts off what runs over, positioned elements included,
  // without locking the scroll of a window smaller than the graphic, which
  // overflow: hidden on body does.
  const style = `<style data-wirely-frame="${width}x${height}">html,body{${box}}body{contain:paint!important}</style>`;
  const at = /<head\b[^>]*>/i.exec(page) ?? /<html\b[^>]*>/i.exec(page) ?? /^\s*<!doctype[^>]*>/i.exec(page);
  const start = at ? at.index + at[0].length : 0;
  return page.slice(0, start) + style + page.slice(start);
};

/** An empty graphic. The root element is there so the insert tools have something to add to. */
export const blankGraphicHtml = (size: GraphicSize) =>
  setGraphicSize(
    '<!doctype html><html><head></head><body><div style="width:100%;height:100%;box-sizing:border-box;padding:80px;' +
      'background:#ffffff;color:#111111;font-family:system-ui,sans-serif"></div></body></html>',
    size,
  );
