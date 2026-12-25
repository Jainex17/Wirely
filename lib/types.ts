import type { CameraState } from "@/lib/canvasScene";
import type { SectionType } from "@/lib/sectionLayouts";

export type DeviceType = "desktop" | "tablet" | "mobile";

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export interface Point2D {
  x: number;
  y: number;
}

export type PagePositionMap = Record<string, Point2D>;

export interface PageIdentity {
  id: string;
}

export interface PageTitle extends PageIdentity {
  title: string;
}

/** The most page HTML Wirely stores from one agent write or capture. */
export const PAGE_HTML_MAX_CHARS = 500_000;

/**
 * Vector pages are one SVG artboard sized by the SVG itself, see
 * lib/vectorArtboard.ts. Graphic pages are HTML at a size of their own, see
 * lib/graphicFrame.ts.
 */
export const PAGE_DEVICE_TYPES = ["desktop", "mobile", "vector", "graphic"] as const;
export type PageDeviceType = (typeof PAGE_DEVICE_TYPES)[number];

export const isPageDeviceType = (value: unknown): value is PageDeviceType =>
  PAGE_DEVICE_TYPES.some((deviceType) => deviceType === value);

/** A screen of an app or site, as opposed to artwork with a size of its own. */
export const isScreenDevice = (value: unknown): value is "desktop" | "mobile" =>
  value === "desktop" || value === "mobile";

export interface PageRecord extends PageTitle {
  iframeUrl?: string;
  iframeHtml?: string;
  deviceType?: PageDeviceType;
  /** The tab whose canvas this page is on. */
  tabId: string;
  sections: string[];
}

export interface SectionRecord {
  id: string;
  type: SectionType;
  layoutId: string;
  name?: string;
  backgroundColor?: string;
  content: JsonObject;
}

export type SectionData = SectionRecord;

/** One canvas inside a project. Every page is on exactly one tab. */
export interface ProjectTab {
  id: string;
  name: string;
}

/** A named set of pages drawn as one frame on the canvas. A page is in at most one group. */
export interface PageGroup {
  id: string;
  name: string;
  pageIds: string[];
}

export interface PersistedWireLayout {
  version?: number;
  camera?: Partial<CameraState>;
  pagePositions?: PagePositionMap;
  pageStackOrder?: string[];
  pageGroups?: PageGroup[];
  /** Last measured height of each page, so frames open at their real height. */
  pageFrameHeights?: Record<string, number>;
  /** When the agent arrangement this layout already holds was written. */
  arrangedAt?: string | null;
  /** That arrangement while it still re-flows the rows, null once the user dragged a page. */
  arrangement?: unknown;
  /** The tab the user had open. `camera` is that tab's camera; the others are here. */
  activeTabId?: string;
  tabCameras?: Record<string, Partial<CameraState>>;
}
