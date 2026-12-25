/**
 * Renders stored page HTML to a PNG or PDF with headless Chromium.
 *
 * The preview it is meant to match runs allowlisted CDN scripts with
 * JavaScript enabled, so the renderer does the same. Not every write path
 * sanitizes before storing (the page PATCH route saves client HTML as sent),
 * so the renderer sanitizes again. That puts the preview's CSP, including
 * connect-src 'none', in front of any script, which keeps a stored page from
 * making this server fetch internal URLs and screenshot the answer. Local development drives a Chrome
 * installed on the machine; the deployment target is serverless Linux, where
 * `@sparticuz/chromium` ships a matching binary. Both are loaded lazily so no
 * other route ever pays for the dependency.
 */
import { accessSync, constants } from "node:fs";

import type { Browser, Page } from "puppeteer-core";

import { collectStyleMap } from "@/lib/buildCheck";
import { getPageFrameSize } from "@/lib/canvasScene";
import { sanitizeIframeHtml } from "@/lib/iframeSecurity";
import { createHostGuard, requestHostname } from "@/lib/mcp/hostGuard";
import type { VisualLintData } from "@/lib/mcp/diagnostics";

/** A failure the user can act on, as opposed to an internal bug. */
export class ScreenshotUnavailableError extends Error {}

const MACOS_CHROME_PATHS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];

const isExecutable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const resolveLocalExecutablePath = (): string | null => {
  const configured = process.env.CHROME_PATH?.trim();
  if (configured) return configured;
  return MACOS_CHROME_PATHS.find(isExecutable) ?? null;
};

const BROWSER_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--hide-scrollbars",
];

const launchBrowser = async (): Promise<Browser> => {
  const puppeteer = await import("puppeteer-core");

  if (process.platform !== "linux") {
    const executablePath = resolveLocalExecutablePath();
    if (!executablePath) {
      throw new ScreenshotUnavailableError(
        "No Chromium is available for screenshots. Install Google Chrome, or set CHROME_PATH to its binary path.",
      );
    }
    return puppeteer.launch({ executablePath, headless: true, args: BROWSER_ARGS });
  }

  const chromium = (await import("@sparticuz/chromium")).default;
  return puppeteer.launch({
    args: [...chromium.args, ...BROWSER_ARGS],
    executablePath: await chromium.executablePath(),
    headless: true,
  });
};

/**
 * One browser per serverless instance, reused across warm invocations. Kept on
 * globalThis so Next's dev-mode module reloading does not spawn a copy per
 * render.
 */
const globalForBrowser = globalThis as typeof globalThis & {
  __wirelyBrowserPromise?: Promise<Browser> | null;
};

export const getBrowser = (): Promise<Browser> => {
  if (!globalForBrowser.__wirelyBrowserPromise) {
    const launching = launchBrowser();
    globalForBrowser.__wirelyBrowserPromise = launching;
    // A rejected launch must not stay cached: the failure (no Chrome yet, a
    // transient OOM) would replay forever, and only a restart would clear it.
    void launching.catch(() => {
      globalForBrowser.__wirelyBrowserPromise = null;
    });
  }
  return globalForBrowser.__wirelyBrowserPromise;
};

export const forgetBrowser = () => {
  globalForBrowser.__wirelyBrowserPromise = null;
};

export const isBrowserGone = (error: unknown) => {
  const text = error instanceof Error ? error.message : String(error);
  return /closed|disconnected|crashed|session deleted/i.test(text);
};

/** Beyond this a full-page PNG is too large to ship in one tool response. */
const MAX_PNG_BYTES = 2_500_000;

export interface RenderedPng {
  base64: string;
  mimeType: "image/png" | "image/jpeg";
  /** False when the page was too tall and only the viewport was captured. */
  fullPage: boolean;
  /** Raw layout measurements, present only when lint was requested. */
  lint?: VisualLintData;
}

/**
 * Runs inside the page, so it is serialized and must not reference anything
 * outside its own body. It only measures; `lib/mcp/diagnostics.ts` judges.
 */
const collectVisualLintData = (): VisualLintData => {
  const MAX_ELEMENTS = 4000;
  const MAX_CONTRAST = 300;
  const MAX_OVERFLOWING = 5;
  const MAX_CLIPPED = 10;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const colorCache = new Map<string, [number, number, number, number]>();
  // Computed colors may be oklch() or color() strings; painting them lets the
  // browser convert to sRGB bytes instead of parsing every color syntax here.
  const toBytes = (color: string): [number, number, number, number] => {
    const cached = colorCache.get(color);
    if (cached) return cached;
    let bytes: [number, number, number, number] = [0, 0, 0, 0];
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1);
      // An unparseable color leaves fillStyle unchanged, so reset it first.
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      bytes = [r, g, b, a];
    }
    colorCache.set(color, bytes);
    return bytes;
  };

  const describe = (el: Element) => {
    const classes = Array.from(el.classList).slice(0, 2);
    const name = [el.tagName.toLowerCase(), ...classes].join(".");
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return text ? `${name} "${text}"` : name;
  };

  const hasOwnText = (el: Element) =>
    Array.from(el.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "",
    );

  const viewportWidth = window.innerWidth;
  const overflowing: string[] = [];
  const clipped: string[] = [];
  const contrast: VisualLintData["contrast"] = [];

  const elements = Array.from(document.body?.querySelectorAll("*") ?? []).slice(0, MAX_ELEMENTS);
  for (const el of elements) {
    const rect = el.getBoundingClientRect();
    if (overflowing.length < MAX_OVERFLOWING && rect.right > viewportWidth + 1) {
      // Report the outermost offender; its children overflow only because it does.
      const parentRight = el.parentElement?.getBoundingClientRect().right ?? 0;
      if (parentRight <= viewportWidth + 1) overflowing.push(describe(el));
    }

    if (!hasOwnText(el)) continue;
    const style = getComputedStyle(el);

    const hides = (value: string) => value === "hidden" || value === "clip";
    // Ellipsis and line clamp are deliberate truncation, and a 1px box is the
    // sr-only pattern for screen reader text. Neither is a layout bug.
    const intentional =
      style.textOverflow === "ellipsis" ||
      (style.webkitLineClamp !== "" && style.webkitLineClamp !== "none") ||
      el.clientWidth <= 1 ||
      el.clientHeight <= 1;
    if (
      clipped.length < MAX_CLIPPED &&
      !intentional &&
      (hides(style.overflowX) || hides(style.overflowY)) &&
      (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
    ) {
      clipped.push(describe(el));
    }

    if (
      contrast.length >= MAX_CONTRAST ||
      rect.width === 0 ||
      rect.height === 0 ||
      style.visibility !== "visible"
    ) {
      continue;
    }
    const layers: VisualLintData["contrast"][number]["layers"] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const layerStyle = node === el ? style : getComputedStyle(node);
      layers.push({
        color: toBytes(layerStyle.backgroundColor),
        hasImage: layerStyle.backgroundImage !== "none",
      });
    }
    contrast.push({
      label: describe(el),
      text: toBytes(style.color),
      layers,
      fontSizePx: parseFloat(style.fontSize),
      fontWeight: Number(style.fontWeight) || 400,
    });
  }

  return {
    scrollWidth: document.documentElement.scrollWidth,
    viewportWidth,
    overflowing,
    clipped,
    contrast,
  };
};

/** Opens the page HTML at its device's frame size and waits for it to settle, then hands it to `render`. */
const withLoadedPage = async <T>(
  html: string,
  deviceType: string,
  scale: number,
  render: (page: Page) => Promise<T>,
): Promise<T> => {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setViewport({
      ...getPageFrameSize({ deviceType, iframeHtml: html }, "desktop"),
      deviceScaleFactor: scale,
    });
    // A Mac in dark mode gives headless Chrome a dark default page color,
    // which the canvas, where the page renders in the user's browser, does not show.
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);

    // Pages may load images and fonts from any https host, and this browser
    // runs on the server. Every request, redirects included, goes through the
    // same private-address guard as website imports.
    const isAllowedHost = createHostGuard();
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const target = request.url();
      if (target.startsWith("data:") || target.startsWith("blob:") || target === "about:blank") {
        void request.continue();
        return;
      }
      const hostname = requestHostname(target);
      if (!hostname) {
        void request.abort("blockedbyclient");
        return;
      }
      void isAllowedHost(hostname).then((allowed) =>
        allowed ? request.continue() : request.abort("blockedbyclient"),
      );
    });

    await page.setContent(sanitizeIframeHtml(html), { waitUntil: "load", timeout: 20_000 });
    // Give allowlisted CDN scripts and https images a moment to land. A slow
    // one degrades the screenshot instead of failing the tool call.
    await page
      .waitForNetworkIdle({ idleTime: 400, timeout: 5_000 })
      .catch(() => undefined);
    await page
      .evaluate(() => document.fonts.ready.then(() => undefined))
      .catch(() => undefined);
    return await render(page);
  } finally {
    await page.close().catch(() => undefined);
  }
};

/**
 * Retries once on a browser that died between invocations, which is the one
 * failure a cold serverless instance regularly produces.
 */
const withBrowserRetry = async <T>(render: () => Promise<T>): Promise<T> => {
  try {
    return await render();
  } catch (error) {
    if (!isBrowserGone(error)) throw error;
    forgetBrowser();
    return render();
  }
};

/** The best JPEG of the viewport that fits in `maxBytes`. Fails with a reason when none does. */
const screenshotJpeg = async (page: Page, maxBytes: number) => {
  let jpeg = await page.screenshot({ type: "jpeg", quality: 92 });
  for (const quality of [80, 60, 40, 20]) {
    if (jpeg.byteLength <= maxBytes) break;
    jpeg = await page.screenshot({ type: "jpeg", quality });
  }
  if (jpeg.byteLength > maxBytes) {
    throw new ScreenshotUnavailableError("This graphic is too large and detailed to export. Make its width and height smaller.");
  }
  return jpeg;
};

const renderOnce = (
  html: string,
  deviceType: string,
  lint: boolean,
  scale: number,
): Promise<RenderedPng> =>
  withLoadedPage(html, deviceType, scale, async (page) => {
    const isGraphic = deviceType === "graphic";
    let png = await page.screenshot({ type: "png", fullPage: !isGraphic });
    let fullPage = true;
    let mimeType: RenderedPng["mimeType"] = "image/png";
    const maxBytes = MAX_PNG_BYTES * scale * scale;
    if (png.byteLength > maxBytes && isGraphic) {
      // Its frame is all there is to capture, so cropping saves nothing. A photo
      // makes it this large, and a photo is what JPEG is for.
      png = await screenshotJpeg(page, maxBytes);
      mimeType = "image/jpeg";
    } else if (png.byteLength > maxBytes) {
      png = await page.screenshot({ type: "png", fullPage: false });
      fullPage = false;
    }
    const lintData = lint ? await page.evaluate(collectVisualLintData) : undefined;
    return { base64: Buffer.from(png).toString("base64"), mimeType, fullPage, lint: lintData };
  });

/** Screenshots the page HTML at its device's frame size. */
export const renderPagePng = (
  html: string,
  deviceType: string,
  lint = false,
  /** Device pixel ratio, for a sharper export. The byte cap grows with it. */
  scale = 1,
): Promise<RenderedPng> => withBrowserRetry(() => renderOnce(html, deviceType, lint, scale));

/** Screenshots a graphic as a JPEG, for a photo too large to export as a PNG. */
export const renderPageJpeg = (html: string, deviceType: string, maxBytes: number): Promise<Uint8Array> =>
  withBrowserRetry(() => withLoadedPage(html, deviceType, 1, (page) => screenshotJpeg(page, maxBytes)));

/** A build check compares at most this much of a page's height, in CSS px. */
export const MAX_CHECK_HEIGHT_PX = 8_000;

/**
 * Renders a design page for a build check: its style map and a screenshot of
 * up to `MAX_CHECK_HEIGHT_PX` of its height, measured the same way the capture
 * script measures the user's running app.
 */
export const renderPageForCheck = (html: string, deviceType: string) =>
  withBrowserRetry(() =>
    withLoadedPage(html, deviceType, 1, async (page) => {
      const styleMap = await page.evaluate(collectStyleMap);
      const { width } = getPageFrameSize({ deviceType, iframeHtml: html }, "desktop");
      const height = Math.max(1, Math.min(styleMap.height, MAX_CHECK_HEIGHT_PX));
      const png = await page.screenshot({
        type: "png",
        clip: { x: 0, y: 0, width, height },
        captureBeyondViewport: true,
      });
      return { styleMap, png: Buffer.from(png) };
    }),
  );

// PDF pages top out at 200 inches, which is 19,200 CSS px.
const MAX_PDF_HEIGHT_PX = 19_200;

/**
 * Prints the page HTML as one PDF page the size of the whole design, with
 * screen styles, so text stays selectable and shapes stay vector. A design
 * taller than the largest PDF page continues onto more pages of that size.
 */
export const renderPagePdf = (html: string, deviceType: string): Promise<Uint8Array> =>
  withBrowserRetry(() =>
    withLoadedPage(html, deviceType, 1, async (page) => {
      await page.emulateMediaType("screen");
      const frame = getPageFrameSize({ deviceType, iframeHtml: html }, "desktop");
      const { width } = frame;
      const height =
        deviceType === "graphic"
          ? frame.height
          : Math.max(1, await page.evaluate(() => document.documentElement.scrollHeight));
      const fitsOnePage = height <= MAX_PDF_HEIGHT_PX;
      return page.pdf({
        width: `${width}px`,
        height: `${Math.min(height, MAX_PDF_HEIGHT_PX)}px`,
        printBackground: true,
        // A design that fits gets one page, without a blank one after it from rounding.
        ...(fitsOnePage ? { pageRanges: "1" } : {}),
      });
    }),
  );
