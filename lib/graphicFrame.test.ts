import { describe, expect, it } from "bun:test";
import { stripWirelyArtifacts } from "@/lib/agentPrompt";
import { getPageFrameSize } from "@/lib/canvasScene";
import { blankGraphicHtml, clearGraphicSize, findGraphicSize, setGraphicSize } from "@/lib/graphicFrame";
import { sanitizeIframeHtml } from "@/lib/iframeSecurity";

const PAGE = "<!doctype html><html><head><title>Post</title></head><body><p>Hi</p></body></html>";

describe("graphic size", () => {
  it("survives sanitizing and sizes the frame", () => {
    const html = sanitizeIframeHtml(setGraphicSize(PAGE, { width: 1080, height: 1350 }));
    expect(getPageFrameSize({ deviceType: "graphic", iframeHtml: html }, "desktop")).toEqual({ width: 1080, height: 1350 });
    expect(getPageFrameSize({ deviceType: "desktop", iframeHtml: html }, "desktop")).toEqual({ width: 1440, height: 900 });
  });

  it("replaces the size it had, and leaves nothing behind when cleared", () => {
    const resized = setGraphicSize(setGraphicSize(PAGE, { width: 1080, height: 1350 }), { width: 1200, height: 630 });
    expect(resized.match(/data-wirely-frame/g)).toHaveLength(1);
    expect(findGraphicSize(resized)).toEqual({ width: 1200, height: 630 });
    expect(clearGraphicSize(resized)).toBe(PAGE);
  });

  it("goes after the doctype, so the page is not drawn in quirks mode", () => {
    expect(setGraphicSize("<!doctype html><p>Hi</p>", { width: 100, height: 100 })).toStartWith("<!doctype html><style");
    expect(findGraphicSize(sanitizeIframeHtml(setGraphicSize("<p>Hi</p>", { width: 100, height: 100 })))).toEqual({
      width: 100,
      height: 100,
    });
  });

  it("still holds an exported page to its size", () => {
    expect(stripWirelyArtifacts(blankGraphicHtml({ width: 1080, height: 1920 }))).toContain("height:1920px!important");
  });
});
