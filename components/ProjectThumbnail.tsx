"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";

import { toCanvasHtml } from "@/lib/canvasHtml";
import { getPageFrameSize } from "@/lib/canvasScene";
import { hasTailwindRuntime, precompileFrameHtml, warmTailwindFrame } from "@/lib/tailwindFrameBrowser";

const loadInertFrame = () => import("@/components/InertFrame");
const InertFrame = dynamic(loadInertFrame, { ssr: false });

interface PreviewPage {
  id: string;
  title: string;
  deviceType: string;
  htmlContent: string | null;
}

// One scale for every frame, as on the canvas, so a phone page reads smaller
// than a desktop one.
const SCALE = 0.1;

type PreviewState =
  | { status: "idle" | "loading" | "failed" }
  | { status: "ready"; pages: PreviewPage[] };

const ignoreFrame = () => {};

/**
 * One page of a card, drawn the way the canvas draws an idle page: from its
 * saved snapshot, or as inert DOM that is snapshotted for next time. The two
 * share snapshots, so a project seen in the editor shows here at once.
 */
function ThumbnailFrame({ page }: { page: PreviewPage }) {
  const source = page.htmlContent ?? "";
  const { width, height } = getPageFrameSize({ deviceType: page.deviceType, iframeHtml: source }, "desktop");
  const [html, setHtml] = useState<string | null>(null);
  // Snapshots reach to the bottom of the page, and the card shows its top.
  const [pageHeight, setPageHeight] = useState(height);
  const growTo = useCallback((next: number) => setPageHeight(Math.max(height, Math.ceil(next))), [height]);

  const compile = useCallback(() => {
    void precompileFrameHtml(toCanvasHtml(source, height), { background: true }).then((compiled) => {
      // Without its CSS the page would draw as bare text, so it stays blank.
      if (!hasTailwindRuntime(compiled)) setHtml(compiled);
    });
  }, [height, source]);

  return (
    <div
      className="relative shrink-0 overflow-hidden rounded-[2px] bg-white shadow-[0_6px_18px_-10px_rgb(0_0_0/0.8)]"
      style={{ width: width * SCALE, height: height * SCALE }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width, height: pageHeight, transform: `scale(${SCALE})` }}
      >
        <InertFrame
          pageId={page.id}
          source={source}
          html={html}
          isHtmlCurrent={html !== null}
          onDomWanted={compile}
          width={width}
          viewportHeight={height}
          isHidden={false}
          preferSnapshot
          canSnapshot
          onMount={ignoreFrame}
          onHeightChange={growTo}
        />
      </div>
    </div>
  );
}

/**
 * A home card's view of its canvas: the top screen of the first few pages side
 * by side and centred, running off both edges when they do not fit. It fetches
 * only once the card nears the viewport, so a long project list costs nothing
 * until it scrolls into view. `version` changes with every write to the
 * project, so the browser keeps each response until then.
 */
export default function ProjectThumbnail({ projectId, version }: { projectId: string; version: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PreviewState>({ status: "idle" });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;

    const observer = new IntersectionObserver(
      async ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        setState({ status: "loading" });
        // Alongside the first preview rather than after it.
        warmTailwindFrame();
        loadInertFrame().catch(() => {});
        try {
          const response = await fetch(`/api/projects/${projectId}/preview?v=${encodeURIComponent(version)}`);
          if (!response.ok) throw new Error(`Preview failed with ${response.status}`);
          const payload = (await response.json()) as { pages?: PreviewPage[] };
          const pages = (payload.pages ?? []).filter((page) => page.htmlContent?.trim());
          if (!cancelled) setState({ status: "ready", pages });
        } catch {
          if (!cancelled) setState({ status: "failed" });
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(container);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [projectId, version]);

  const pages = state.status === "ready" ? state.pages : [];

  return (
    <div
      ref={containerRef}
      className="relative aspect-[16/10] overflow-hidden bg-background"
    >
      <div className="canvas-dots pointer-events-none absolute inset-0" />
      {(state.status === "ready" && pages.length === 0) || state.status === "failed" ? (
        <p className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
          {state.status === "failed" ? "Preview unavailable" : "Empty canvas"}
        </p>
      ) : null}
      {pages.length > 0 ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.04]">
          {pages.map((page) => (
            <ThumbnailFrame key={page.id} page={page} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
