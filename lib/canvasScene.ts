import { readGraphicSize } from "@/lib/graphicFrame";
import type { InsertKind } from "@/lib/pageTree";
import { readArtboardSize } from "@/lib/vectorArtboard";

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ScenePoint {
  x: number;
  y: number;
}

export interface PageBounds {
  pageId: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SnapGuide {
  orientation: "vertical" | "horizontal";
  position: number;
  start: number;
  end: number;
}

export interface SnapResult {
  position: ScenePoint;
  guides: SnapGuide[];
}

/** One page at a time is live: a sandboxed iframe running its scripts. Every other page is inert DOM. */
export type PageRenderMode = "live" | "inert";

/**
 * Move drags pages, hand pans, element picks an element inside a page, pen
 * draws paths, and comment pins a comment to the element clicked.
 */
export type CanvasTool = "select" | "grab" | "element" | "pen" | "comment" | InsertKind;

export const isInsertTool = (tool: CanvasTool): tool is InsertKind =>
  tool === "frame" || tool === "text" || tool === "square" || tool === "circle";

export type PageFrameDevice = "desktop" | "tablet" | "mobile";

export const PAGE_DEVICE_WIDTHS: Record<PageFrameDevice, number> = {
  desktop: 1440,
  tablet: 768,
  mobile: 375,
};

export const PAGE_DEVICE_HEIGHTS: Record<PageFrameDevice, number> = {
  desktop: 900,
  tablet: 1024,
  mobile: 812,
};

export const resolvePageFrameDevice = (
  pageDeviceType: string | null | undefined,
  fallbackDevice: PageFrameDevice,
): PageFrameDevice => {
  if (pageDeviceType === "mobile" || pageDeviceType === "desktop") {
    return pageDeviceType;
  }
  return fallbackDevice;
};

/**
 * The frame a page draws in on the canvas. Screens take their device's size;
 * a vector page takes its artboard's, and a graphic its own.
 */
export const getPageFrameSize = (
  page: { deviceType?: string | null; iframeHtml?: string | null },
  fallbackDevice: PageFrameDevice,
) => {
  if (page.deviceType === "vector") return readArtboardSize(page.iframeHtml ?? "");
  if (page.deviceType === "graphic") return readGraphicSize(page.iframeHtml ?? "");
  const device = resolvePageFrameDevice(page.deviceType, fallbackDevice);
  return { width: PAGE_DEVICE_WIDTHS[device], height: PAGE_DEVICE_HEIGHTS[device] };
};

export const getPageFrameWidth = (device: PageFrameDevice) =>
  PAGE_DEVICE_WIDTHS[device];

export const getPageFrameHeight = (device: PageFrameDevice) =>
  PAGE_DEVICE_HEIGHTS[device];

export const MIN_CANVAS_ZOOM = 2;
export const MAX_CANVAS_ZOOM = 200;
export const DEFAULT_CANVAS_ZOOM = 64;
// Fitting stops at 100% so one small page does not blow up to fill the canvas.
export const MAX_FIT_ZOOM = 100;
export const ZOOM_STEPS = [2, 5, 10, 25, 50, 75, 100, 125, 150, 200];
export const CANVAS_TOP_OFFSET = 100;
export const PAGE_GAP = 120;
/** Where the design starts below a page's top: the 50px title row plus the 4px column gap. */
export const PAGE_FRAME_TOP = 54;
/** Scene pixels between a group's frame and its pages, on every side. */
export const GROUP_FRAME_PADDING = 80;

const MIN_FIT_PADDING = 48;
const SNAP_DISTANCE_SCREEN_PX = 8;

export const scaleFromZoom = (zoom: number) => Math.max(0.01, zoom / 100);

export const clampZoom = (zoom: number) =>
  Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, zoom));

export const getCanvasAnchor = (viewport: ViewportSize): ScenePoint => ({
  x: viewport.width / 2,
  y: CANVAS_TOP_OFFSET,
});

export const viewportToScene = (
  point: ScenePoint,
  camera: CameraState,
  viewport: ViewportSize,
): ScenePoint => {
  const anchor = getCanvasAnchor(viewport);
  const scale = scaleFromZoom(camera.zoom);

  return {
    x: (point.x - anchor.x - camera.x) / scale,
    y: (point.y - anchor.y - camera.y) / scale,
  };
};

export const sceneToViewport = (
  point: ScenePoint,
  camera: CameraState,
  viewport: ViewportSize,
): ScenePoint => {
  const anchor = getCanvasAnchor(viewport);
  const scale = scaleFromZoom(camera.zoom);

  return {
    x: anchor.x + camera.x + point.x * scale,
    y: anchor.y + camera.y + point.y * scale,
  };
};

export const createBounds = (
  left: number,
  top: number,
  right: number,
  bottom: number,
): Bounds => ({
  left,
  top,
  right,
  bottom,
  width: Math.max(0, right - left),
  height: Math.max(0, bottom - top),
});

export const getViewportBounds = (
  camera: CameraState,
  viewport: ViewportSize,
): Bounds => {
  const topLeft = viewportToScene({ x: 0, y: 0 }, camera, viewport);
  const bottomRight = viewportToScene(
    { x: viewport.width, y: viewport.height },
    camera,
    viewport,
  );

  return createBounds(topLeft.x, topLeft.y, bottomRight.x, bottomRight.y);
};

export const unionBounds = (boundsList: Bounds[]): Bounds | null => {
  if (boundsList.length === 0) {
    return null;
  }

  let left = boundsList[0].left;
  let top = boundsList[0].top;
  let right = boundsList[0].right;
  let bottom = boundsList[0].bottom;

  for (let index = 1; index < boundsList.length; index += 1) {
    const bounds = boundsList[index];
    left = Math.min(left, bounds.left);
    top = Math.min(top, bounds.top);
    right = Math.max(right, bounds.right);
    bottom = Math.max(bottom, bounds.bottom);
  }

  return createBounds(left, top, right, bottom);
};

export const getPageBounds = ({
  pageId,
  position,
  width,
  height,
}: {
  pageId: string;
  position: ScenePoint;
  width: number;
  height: number;
}): PageBounds => ({
  pageId,
  left: position.x,
  top: position.y,
  right: position.x + width,
  bottom: position.y + height,
  width,
  height,
  centerX: position.x + width / 2,
  centerY: position.y + height / 2,
});

export const isBoundsIntersecting = (a: Bounds, b: Bounds) =>
  a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

/**
 * Where every page in a drag goes once the dragged page lands at
 * `draggedPosition`: all of them shift by the same amount, so a multi-page
 * selection keeps its layout.
 */
export const movePagesWith = (
  initialPositions: Readonly<Record<string, ScenePoint>>,
  draggedPageId: string,
  draggedPosition: ScenePoint,
): Record<string, ScenePoint> => {
  const origin = initialPositions[draggedPageId] ?? draggedPosition;
  const deltaX = draggedPosition.x - origin.x;
  const deltaY = draggedPosition.y - origin.y;
  return {
    ...Object.fromEntries(
      Object.entries(initialPositions).map(([pageId, position]) => [
        pageId,
        { x: position.x + deltaX, y: position.y + deltaY },
      ]),
    ),
    [draggedPageId]: draggedPosition,
  };
};

export const getDefaultPageX = (
  index: number,
  totalPages: number,
  pageWidth: number,
) => {
  const totalWidth =
    totalPages * pageWidth + Math.max(0, totalPages - 1) * PAGE_GAP;

  return index * (pageWidth + PAGE_GAP) - totalWidth / 2;
};

/**
 * Picks an x for every page that has no position yet.
 *
 * `getDefaultPageX` centres a whole row and only makes sense when all the pages
 * are placed together. A page that shows up later (a generated concept, an added
 * page) has to go to the right of what is already on the canvas: its neighbours
 * kept positions computed back when the page count was smaller, so reusing the
 * centred slot puts it exactly on top of one of them.
 */
export const placeMissingPages = <T extends { id: string; width: number }>(
  pages: T[],
  positions: Record<string, { x: number } | undefined>,
): Record<string, number> => {
  let rightEdge = Number.NEGATIVE_INFINITY;
  for (const page of pages) {
    const placed = positions[page.id];
    if (placed) rightEdge = Math.max(rightEdge, placed.x + page.width);
  }

  const assigned: Record<string, number> = {};
  pages.forEach((page, index) => {
    if (positions[page.id]) return;
    const x =
      rightEdge === Number.NEGATIVE_INFINITY
        ? getDefaultPageX(index, pages.length, page.width)
        : rightEdge + PAGE_GAP;
    rightEdge = x + page.width;
    assigned[page.id] = x;
  });

  return assigned;
};

export const createDefaultCamera = (): CameraState => ({
  x: 0,
  y: 0,
  zoom: DEFAULT_CANVAS_ZOOM,
});

export const centerOnPoint = ({
  scenePoint,
  viewport,
  zoom,
}: {
  scenePoint: ScenePoint;
  viewport: ViewportSize;
  zoom: number;
}): CameraState => {
  const anchor = getCanvasAnchor(viewport);
  const scale = scaleFromZoom(zoom);

  return {
    x: viewport.width / 2 - anchor.x - scenePoint.x * scale,
    y: viewport.height / 2 - anchor.y - scenePoint.y * scale,
    zoom: clampZoom(zoom),
  };
};

/**
 * The camera a fraction `t` of the way from `from` to `to`. The point at the
 * viewport center moves in a straight line and the zoom changes by a constant
 * ratio, so a glide that also zooms does not swing sideways on the way.
 */
export const interpolateCamera = (
  from: CameraState,
  to: CameraState,
  t: number,
  viewport: ViewportSize,
): CameraState => {
  const center = { x: viewport.width / 2, y: viewport.height / 2 };
  const fromPoint = viewportToScene(center, from, viewport);
  const toPoint = viewportToScene(center, to, viewport);
  return centerOnPoint({
    scenePoint: {
      x: fromPoint.x + (toPoint.x - fromPoint.x) * t,
      y: fromPoint.y + (toPoint.y - fromPoint.y) * t,
    },
    viewport,
    zoom: from.zoom * (to.zoom / from.zoom) ** t,
  });
};

export const fitBounds = ({
  bounds,
  viewport,
  minZoom = MIN_CANVAS_ZOOM,
  maxZoom = MAX_CANVAS_ZOOM,
  padding = MIN_FIT_PADDING,
}: {
  bounds: Bounds;
  viewport: ViewportSize;
  minZoom?: number;
  maxZoom?: number;
  padding?: number;
}): CameraState => {
  const safePadding = Math.max(MIN_FIT_PADDING, padding);
  const availableWidth = Math.max(1, viewport.width - safePadding * 2);
  const availableHeight = Math.max(
    1,
    viewport.height - safePadding * 2 - CANVAS_TOP_OFFSET,
  );
  const boundedWidth = Math.max(1, bounds.width);
  const boundedHeight = Math.max(1, bounds.height);
  const fittedZoom = clampZoom(
    Math.min(
      (availableWidth / boundedWidth) * 100,
      (availableHeight / boundedHeight) * 100,
    ),
  );
  const clampedZoom = Math.min(maxZoom, Math.max(minZoom, fittedZoom));

  return centerOnPoint({
    scenePoint: {
      x: (bounds.left + bounds.right) / 2,
      y: (bounds.top + bounds.bottom) / 2,
    },
    viewport,
    zoom: clampedZoom,
  });
};

/** The next zoom preset above (1) or below (-1) the current zoom. */
export const stepZoom = (zoom: number, direction: 1 | -1) =>
  direction === 1
    ? ZOOM_STEPS.find((step) => step > zoom) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
    : [...ZOOM_STEPS].reverse().find((step) => step < zoom) ?? ZOOM_STEPS[0];

/**
 * Fitting and focusing frame only the top screen of each page. A generated page
 * can run thousands of pixels tall, and fitting its full height zooms out until
 * nothing on the canvas is readable.
 */
export const clipToFirstScreen = (bounds: PageBounds, screenHeight: number) =>
  getPageBounds({
    pageId: bounds.pageId,
    position: { x: bounds.left, y: bounds.top },
    width: bounds.width,
    height: Math.min(bounds.height, screenHeight),
  });

export const zoomAtViewportPoint = ({
  camera,
  viewportPoint,
  viewport,
  nextZoom,
}: {
  camera: CameraState;
  viewportPoint: ScenePoint;
  viewport: ViewportSize;
  nextZoom: number;
}): CameraState => {
  const clampedZoom = clampZoom(nextZoom);
  const scenePoint = viewportToScene(viewportPoint, camera, viewport);
  const anchor = getCanvasAnchor(viewport);
  const scale = scaleFromZoom(clampedZoom);

  return {
    x: viewportPoint.x - anchor.x - scenePoint.x * scale,
    y: viewportPoint.y - anchor.y - scenePoint.y * scale,
    zoom: clampedZoom,
  };
};

const snapDistanceForScale = (scale: number) =>
  SNAP_DISTANCE_SCREEN_PX / Math.max(scale, 0.01);

const lineValues = (bounds: PageBounds) => ({
  vertical: [bounds.left, bounds.centerX, bounds.right],
  horizontal: [bounds.top, bounds.centerY, bounds.bottom],
});

export const getSnappedPagePosition = ({
  movingPageId,
  position,
  width,
  height,
  otherPages,
  scale,
  disabled = false,
}: {
  movingPageId: string;
  position: ScenePoint;
  width: number;
  height: number;
  otherPages: PageBounds[];
  scale: number;
  disabled?: boolean;
}): SnapResult => {
  if (disabled) {
    return { position, guides: [] };
  }

  const movingBounds = getPageBounds({
    pageId: movingPageId,
    position,
    width,
    height,
  });
  const threshold = snapDistanceForScale(scale);
  let bestVertical:
    | { delta: number; guide: SnapGuide }
    | null = null;
  let bestHorizontal:
    | { delta: number; guide: SnapGuide }
    | null = null;

  const movingLines = lineValues(movingBounds);

  for (const page of otherPages) {
    if (page.pageId === movingPageId) {
      continue;
    }
    const pageLines = lineValues(page);

    for (const movingLine of movingLines.vertical) {
      for (const pageLine of pageLines.vertical) {
        const delta = pageLine - movingLine;
        if (Math.abs(delta) > threshold) {
          continue;
        }
        if (!bestVertical || Math.abs(delta) < Math.abs(bestVertical.delta)) {
          bestVertical = {
            delta,
            guide: {
              orientation: "vertical",
              position: pageLine,
              start: Math.min(movingBounds.top, page.top),
              end: Math.max(movingBounds.bottom, page.bottom),
            },
          };
        }
      }
    }

    for (const movingLine of movingLines.horizontal) {
      for (const pageLine of pageLines.horizontal) {
        const delta = pageLine - movingLine;
        if (Math.abs(delta) > threshold) {
          continue;
        }
        if (
          !bestHorizontal ||
          Math.abs(delta) < Math.abs(bestHorizontal.delta)
        ) {
          bestHorizontal = {
            delta,
            guide: {
              orientation: "horizontal",
              position: pageLine,
              start: Math.min(movingBounds.left, page.left),
              end: Math.max(movingBounds.right, page.right),
            },
          };
        }
      }
    }
  }

  return {
    position: {
      x: position.x + (bestVertical?.delta ?? 0),
      y: position.y + (bestHorizontal?.delta ?? 0),
    },
    guides: [bestVertical?.guide, bestHorizontal?.guide].filter(
      (guide): guide is SnapGuide => Boolean(guide),
    ),
  };
};

/**
 * Device pixels per page pixel a page snapshot holds (see `lib/pageSnapshot.ts`).
 * Drawn larger than this on screen it looks soft, so the page draws as DOM.
 */
export const SNAPSHOT_SCALE = 0.5;

/**
 * The pages to draw as DOM rather than as a snapshot: those on or near the
 * screen while the zoom shows them larger than their snapshot holds. Below
 * that zoom none are, which keeps a zoomed out canvas of many pages as cheap
 * as a few pictures. The quarter screen of margin keeps a short pan from
 * showing a soft page at its edge.
 */
export const getSharpPageIds = ({
  camera,
  viewport,
  pageBounds,
  pixelRatio,
}: {
  camera: CameraState;
  viewport: ViewportSize;
  pageBounds: Iterable<PageBounds>;
  pixelRatio: number;
}) => {
  if (scaleFromZoom(camera.zoom) * pixelRatio <= SNAPSHOT_SCALE) return [];
  const screen = getViewportBounds(camera, viewport);
  const near = createBounds(
    screen.left - screen.width / 4,
    screen.top - screen.height / 4,
    screen.right + screen.width / 4,
    screen.bottom + screen.height / 4,
  );
  return Array.from(pageBounds).flatMap((bounds) => (isBoundsIntersecting(bounds, near) ? [bounds.pageId] : []));
};

const EDGE_PAN_ZONE_PX = 48;
const EDGE_PAN_MAX_SPEED_PX = 20;

/**
 * How far to pan the canvas this frame while a page or group is dragged near
 * its edge, in screen pixels. Speed grows as the pointer nears the edge and
 * stays at full speed past it, so dragging off the canvas keeps scrolling.
 */
export const getEdgePanVelocity = (pointer: ScenePoint, canvas: Bounds): ScenePoint => {
  const speedAlong = (position: number, start: number, end: number) => {
    if (position < start + EDGE_PAN_ZONE_PX) {
      return -EDGE_PAN_MAX_SPEED_PX * Math.min(1, (start + EDGE_PAN_ZONE_PX - position) / EDGE_PAN_ZONE_PX);
    }
    if (position > end - EDGE_PAN_ZONE_PX) {
      return EDGE_PAN_MAX_SPEED_PX * Math.min(1, (position - end + EDGE_PAN_ZONE_PX) / EDGE_PAN_ZONE_PX);
    }
    return 0;
  };
  return {
    x: speedAlong(pointer.x, canvas.left, canvas.right),
    y: speedAlong(pointer.y, canvas.top, canvas.bottom),
  };
};
