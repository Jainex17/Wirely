/**
 * Pixel art. A sprite is a vector page whose artboard carries
 * `data-wirely-pixels="32x32"` and one <path> per color in grid units, so every
 * place that draws, sizes, or exports a vector page already handles it. The
 * SVG is the only copy of the grid: the pixel editor and the agent tools read
 * it back from the paths. Markup this file did not write has no grid, and the
 * page is then a plain vector page.
 */
import { findArtboardSpan, prepareArtboardHtml } from "@/lib/vectorArtboard";

/** Rows of `width` cells from the top left, each a lowercase #rrggbb or null for transparent. */
export interface PixelGrid {
  width: number;
  height: number;
  cells: Array<string | null>;
}

export const MIN_GRID_SIDE = 8;
/** The noisiest 128 by 128 sprite is about 280,000 characters, inside the page limit. */
export const MAX_GRID_SIDE = 128;

/** Names a sprite's colors when it is read as text. Its length is the color limit. */
const COLOR_KEYS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+-";
export const MAX_PIXEL_COLORS = COLOR_KEYS.length;
/** In rows of text: a transparent pixel, and one a drawing leaves as it is. */
export const TRANSPARENT_KEY = ".";
export const KEEP_KEY = " ";

// The longer side of the artboard a sprite is drawn at, in page px. Whole
// pixels only, so every cell is the same size.
const ARTBOARD_SIDE = 512;

const PIXELS_ATTRIBUTE = "data-wirely-pixels";
const PATH_PATTERN = /<path fill="(#[0-9a-f]{6})" d="((?:M\d+ \d+h\d+v1h-\d+z)*)"\s*(?:\/>|><\/path>)/g;
const RUN_PATTERN = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/g;

export const createPixelGrid = (width: number, height: number): PixelGrid => ({
  width,
  height,
  cells: new Array<string | null>(width * height).fill(null),
});

export const listPixelColors = (grid: PixelGrid) => [
  ...new Set(grid.cells.filter((color): color is string => color !== null)),
];

/** How many page px one cell takes. */
export const pixelScale = ({ width, height }: Pick<PixelGrid, "width" | "height">) =>
  Math.floor(ARTBOARD_SIDE / Math.max(width, height));

const gridPaths = (grid: PixelGrid) => {
  const runs = new Map<string, string>();
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width; ) {
      const color = grid.cells[y * grid.width + x];
      let end = x + 1;
      while (end < grid.width && grid.cells[y * grid.width + end] === color) end += 1;
      if (color) runs.set(color, `${runs.get(color) ?? ""}M${x} ${y}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  }
  return [...runs].map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join("");
};

/** A new sprite as a vector page. */
export const pixelGridToHtml = (grid: PixelGrid) => {
  const scale = pixelScale(grid);
  return prepareArtboardHtml(
    `<svg xmlns="http://www.w3.org/2000/svg" ${PIXELS_ATTRIBUTE}="${grid.width}x${grid.height}" ` +
      `width="${grid.width * scale}" height="${grid.height * scale}" viewBox="0 0 ${grid.width} ${grid.height}" ` +
      `shape-rendering="crispEdges">${gridPaths(grid)}</svg>`,
  );
};

/** The grid a page holds, or null when the page is not a sprite this file wrote. */
export const readPixelGrid = (html: string): PixelGrid | null => {
  if (!html.includes(PIXELS_ATTRIBUTE)) return null;
  const span = findArtboardSpan(html);
  if (!span) return null;
  const size = /\sdata-wirely-pixels="(\d{1,3})x(\d{1,3})"/.exec(html.slice(span.start, span.openEnd));
  if (!size) return null;
  const grid = { width: Number(size[1]), height: Number(size[2]) };
  if ([grid.width, grid.height].some((side) => side < MIN_GRID_SIDE || side > MAX_GRID_SIDE)) return null;

  const inner = html.slice(span.openEnd, span.closeStart).replace(/\sdata-wirely-id="[^"]*"/g, "");
  if (inner.replace(PATH_PATTERN, "").trim() !== "") return null;
  const { cells } = createPixelGrid(grid.width, grid.height);
  for (const [, color, d] of inner.matchAll(PATH_PATTERN)) {
    for (const [, x, y, length, back] of d.matchAll(RUN_PATTERN)) {
      if (length !== back || Number(x) + Number(length) > grid.width || Number(y) >= grid.height) return null;
      const start = Number(y) * grid.width + Number(x);
      cells.fill(color, start, start + Number(length));
    }
  }
  return { ...grid, cells };
};

/** Puts a changed grid of the same size back on its page. Null when the page no longer holds one. */
export const writePixelGrid = (html: string, grid: PixelGrid) => {
  const current = readPixelGrid(html);
  const span = findArtboardSpan(html);
  if (!span || current?.width !== grid.width || current.height !== grid.height) return null;
  return html.slice(0, span.openEnd) + gridPaths(grid) + html.slice(span.closeStart);
};

/**
 * Applies the change from `before` to `after` to `current`, cell by cell, so
 * two people drawing on one sprite both keep their pixels. Where both drew, the
 * change wins, or with `keepNewer` what is there now. Null when any of the
 * three is not a sprite of the same size, or no pixel changed.
 */
export const mergePixelEdit = (current: string, before: string, after: string, { keepNewer = false } = {}) => {
  const [grid, from, to] = [current, before, after].map(readPixelGrid);
  if (!grid || !from || !to || from.width !== to.width || from.height !== to.height) return null;
  if (grid.width !== to.width || grid.height !== to.height) return null;
  if (from.cells.every((color, index) => color === to.cells[index])) return null;
  const cells = grid.cells.map((color, index) => {
    const isChanged = from.cells[index] !== to.cells[index];
    return isChanged && !(keepNewer && color !== from.cells[index]) ? to.cells[index] : color;
  });
  return writePixelGrid(current, { ...grid, cells });
};

/** Every cell on the line between two cells, so a fast stroke leaves no gaps. */
export const lineCells = (from: { x: number; y: number }, to: { x: number; y: number }) => {
  const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  return Array.from({ length: steps + 1 }, (_, step) => {
    const ratio = steps === 0 ? 0 : step / steps;
    return { x: Math.round(from.x + (to.x - from.x) * ratio), y: Math.round(from.y + (to.y - from.y) * ratio) };
  });
};

/** The cells joined to `start` side by side that share its color, for the fill tool. */
export const connectedCells = (grid: PixelGrid, start: number) => {
  const color = grid.cells[start];
  const found = new Set([start]);
  const queue = [start];
  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    const x = index % grid.width;
    for (const next of [
      x > 0 ? index - 1 : -1,
      x < grid.width - 1 ? index + 1 : -1,
      index - grid.width,
      index + grid.width,
    ]) {
      if (next < 0 || next >= grid.cells.length || found.has(next) || grid.cells[next] !== color) continue;
      found.add(next);
      queue.push(next);
    }
  }
  return [...found];
};

const normalizeColor = (value: string) => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1].toLowerCase();
  if (!hex) return null;
  return `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex}`;
};

export type PixelDrawing = { ok: true; grid: PixelGrid } | { ok: false; error: string };

/**
 * Draws rows of text on a grid with their top left at `x`, `y`: one character
 * per pixel, each named in `palette`. Rejects anything it would have to guess
 * at, since a row one character short shifts the whole sprite.
 */
export const drawPixelRows = (
  base: PixelGrid,
  { rows, palette, x = 0, y = 0 }: { rows: string[]; palette: Record<string, string>; x?: number; y?: number },
): PixelDrawing => {
  const colors = new Map<string, string | null>([[TRANSPARENT_KEY, null]]);
  for (const [key, value] of Object.entries(palette)) {
    if ([...key].length !== 1 || key === TRANSPARENT_KEY || key === KEEP_KEY) {
      return { ok: false, error: `Palette key ${JSON.stringify(key)} must be one character, and not "." or a space.` };
    }
    const color = normalizeColor(value);
    if (!color) return { ok: false, error: `Palette color ${JSON.stringify(value)} must be a hex color like #ff8800.` };
    colors.set(key, color);
  }

  const cells = [...base.cells];
  const width = [...(rows[0] ?? "")].length;
  if (x + width > base.width || y + rows.length > base.height) {
    return {
      ok: false,
      error: `${width} by ${rows.length} pixels at ${x},${y} do not fit on a ${base.width} by ${base.height} sprite.`,
    };
  }
  for (const [rowIndex, row] of rows.entries()) {
    const keys = [...row];
    if (keys.length !== width) {
      return {
        ok: false,
        error: `Every row must be as long as the first. Row ${rowIndex + 1} has ${keys.length} characters, not ${width}.`,
      };
    }
    for (const [column, key] of keys.entries()) {
      if (key === KEEP_KEY) continue;
      const color = colors.get(key);
      if (color === undefined) {
        return { ok: false, error: `Row ${rowIndex + 1} uses ${JSON.stringify(key)}, which is not in the palette.` };
      }
      cells[(y + rowIndex) * base.width + x + column] = color;
    }
  }
  const grid = { ...base, cells };
  // Two people drawing at once can take a sprite past the limit. It can still be
  // drawn on, as long as it gains no colors.
  return listPixelColors(grid).length > Math.max(MAX_PIXEL_COLORS, listPixelColors(base).length)
    ? { ok: false, error: `A sprite can have at most ${MAX_PIXEL_COLORS} colors.` }
    : { ok: true, grid };
};

/** The sprite as the palette and rows `drawPixelRows` takes. */
export const pixelGridToRows = (grid: PixelGrid) => {
  // A sprite past the color limit goes on into accented letters.
  const keyOf = (index: number) => COLOR_KEYS[index] ?? String.fromCodePoint(0x100 + index);
  const keyByColor = new Map(listPixelColors(grid).map((color, index) => [color, keyOf(index)]));
  return {
    palette: Object.fromEntries([...keyByColor].map(([color, key]) => [key, color])),
    rows: Array.from({ length: grid.height }, (_, y) =>
      grid.cells
        .slice(y * grid.width, (y + 1) * grid.width)
        .map((color) => (color === null ? TRANSPARENT_KEY : keyByColor.get(color)))
        .join(""),
    ),
  };
};
