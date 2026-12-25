import { describe, expect, it } from "bun:test";
import { sanitizeIframeHtml } from "@/lib/iframeSecurity";
import { getNodeAttribute, stampNodeIds } from "@/lib/pageNodes";
import {
  connectedCells,
  createPixelGrid,
  drawPixelRows,
  lineCells,
  MAX_GRID_SIDE,
  MAX_PIXEL_COLORS,
  pixelGridToHtml,
  pixelGridToRows,
  readPixelGrid,
  writePixelGrid,
} from "@/lib/pixelArt";
import { PAGE_HTML_MAX_CHARS } from "@/lib/types";
import { appendPenPath, exportArtboardSvg, readArtboardSize } from "@/lib/vectorArtboard";

const HEART = [
  "..aa.aa.",
  ".abbabba",
  ".abbbbba",
  ".abbbbba",
  "..abbba.",
  "...aba..",
  "....a...",
  "........",
];
const palette = { a: "#7f1d1d", b: "#F43" };

const draw = (rows: string[], colors: Record<string, string>, base = createPixelGrid(8, 8), at = {}) => {
  const drawing = drawPixelRows(base, { rows, palette: colors, ...at });
  if (!drawing.ok) throw new Error(drawing.error);
  return drawing.grid;
};

describe("a sprite page", () => {
  const heart = draw(HEART, palette);

  it("reads back what was drawn, after sanitizing and stamping", () => {
    const stored = stampNodeIds(sanitizeIframeHtml(pixelGridToHtml(heart)));
    expect(pixelGridToRows(readPixelGrid(stored)!)).toEqual({
      palette: { a: "#7f1d1d", b: "#ff4433" },
      rows: HEART,
    });
  });

  it("is framed at a whole number of page pixels per cell", () => {
    expect(readArtboardSize(pixelGridToHtml(createPixelGrid(8, 8)))).toEqual({ width: 512, height: 512 });
    expect(readArtboardSize(pixelGridToHtml(createPixelGrid(48, 24)))).toEqual({ width: 480, height: 240 });
    expect(readArtboardSize(pixelGridToHtml(createPixelGrid(128, 8)))).toEqual({ width: 512, height: 32 });
  });

  it("keeps the page around the artboard when its pixels change", () => {
    const stored = stampNodeIds(sanitizeIframeHtml(pixelGridToHtml(heart)));
    const rootId = /<svg[^>]*data-wirely-id="([^"]+)"/.exec(stored)![1];
    const next = writePixelGrid(stored, createPixelGrid(8, 8))!;
    expect(readPixelGrid(next)!.cells.every((cell) => cell === null)).toBe(true);
    expect(getNodeAttribute(next, rootId, "viewBox")).toBe("0 0 8 8");
    expect(writePixelGrid(stored, createPixelGrid(16, 16))).toBeNull();
  });

  it("is picked as one element, not one per color", () => {
    const stamped = stampNodeIds(pixelGridToHtml(heart));
    expect(stamped.match(/data-wirely-id=/g)).toHaveLength(1);
  });

  it("is a plain vector page once anything else is drawn on it", () => {
    const html = pixelGridToHtml(heart);
    expect(readPixelGrid(appendPenPath(html, '<path d="M0 0L3 3" stroke="#000"/>'))).toBeNull();
    expect(readPixelGrid(html.replace("M2 0h2", "M7 0h2"))).toBeNull();
    expect(readPixelGrid('<svg data-wirely-artboard viewBox="0 0 8 8"></svg>')).toBeNull();
    expect(writePixelGrid("<p>Not a sprite</p>", heart)).toBeNull();
  });

  it("exports an svg without Wirely's marks", () => {
    const svg = exportArtboardSvg(pixelGridToHtml(heart))!;
    expect(svg).not.toContain("data-wirely");
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  it("fits a page at its largest and noisiest", () => {
    const grid = createPixelGrid(MAX_GRID_SIDE, MAX_GRID_SIDE);
    grid.cells = grid.cells.map((_, index) => `#${(index % MAX_PIXEL_COLORS).toString(16).padStart(6, "0")}`);
    const html = sanitizeIframeHtml(pixelGridToHtml(grid));
    expect(html.length).toBeLessThan(PAGE_HTML_MAX_CHARS);
    expect(readPixelGrid(html)!.cells).toEqual(grid.cells);
  });
});

describe("drawPixelRows", () => {
  it("changes only the part it covers, and leaves pixels under a space alone", () => {
    const base = draw(HEART, palette);
    const next = draw(["c.", " c"], { c: "#00ff00" }, base, { x: 2, y: 1 });
    // Colors are named again in the order they come, so green is "b" here.
    expect(pixelGridToRows(next).palette).toEqual({ a: "#7f1d1d", b: "#00ff00", c: "#ff4433" });
    expect(pixelGridToRows(next).rows.slice(0, 4)).toEqual(["..aa.aa.", ".ab.acca", ".acbccca", ".accccca"]);
  });

  it("refuses rows it would have to guess at", () => {
    const base = createPixelGrid(8, 8);
    const error = (rows: string[], colors: Record<string, string>, at = {}) => {
      const drawing = drawPixelRows(base, { rows, palette: colors, ...at });
      return drawing.ok ? null : drawing.error;
    };
    expect(error(["aa", "a"], { a: "#000" })).toContain("Row 2 has 1 characters, not 2");
    expect(error(["ab"], { a: "#000" })).toContain('"b", which is not in the palette');
    expect(error(["aa"], { a: "#000" }, { x: 7 })).toContain("do not fit");
    expect(error(["a"], { a: "red" })).toContain("hex color");
    expect(error(["a"], { ab: "#000" })).toContain("one character");
    expect(error(["."], { ".": "#000" })).toContain("one character");
  });
});

describe("a sprite past the color limit", () => {
  // What a merge of two people's last allowed colors leaves.
  const grid = createPixelGrid(16, 16);
  grid.cells = grid.cells.map((_, index) => `#0000${(index % (MAX_PIXEL_COLORS + 2)).toString(16).padStart(2, "0")}`);

  it("still reads and draws back whole", () => {
    const { palette: colors, rows } = pixelGridToRows(grid);
    expect(rows.every((row) => [...row].length === 16)).toBe(true);
    const drawing = drawPixelRows(grid, { rows, palette: colors });
    expect(drawing.ok && drawing.grid.cells).toEqual(grid.cells);
  });

  it("takes no more colors", () => {
    expect(drawPixelRows(grid, { rows: ["n"], palette: { n: "#ffffff" }, x: 15, y: 15 }).ok).toBe(false);
  });
});

describe("editing", () => {
  it("joins two points of a fast stroke", () => {
    expect(lineCells({ x: 0, y: 0 }, { x: 3, y: 1 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
    ]);
    expect(lineCells({ x: 2, y: 2 }, { x: 2, y: 2 })).toEqual([{ x: 2, y: 2 }]);
  });

  it("fills one area and does not wrap around the edges", () => {
    const grid = draw(["a......a", "aaaaaaaa"], { a: "#000" });
    expect(connectedCells(grid, 1).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(connectedCells(grid, 0)).toHaveLength(10);
  });
});
