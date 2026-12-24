import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { JSDOM } from "jsdom";
import { sanitizeIframeHtml } from "@/lib/iframeSecurity";
import { stripWirelyArtifacts } from "@/lib/agentPrompt";
import { stampNodeIds } from "@/lib/pageNodes";
import {
  addPlayScript,
  BACK_TARGET,
  CLOSE_TARGET,
  findNavigationMismatches,
  linkOptionsError,
  PAGE_ACTION_ATTRIBUTE,
  PAGE_LINK_ATTRIBUTE,
  PAGE_TRANSITION_ATTRIBUTE,
  parseFlowInput,
  parsePageAction,
  parsePageTransition,
  PLAY_GOTO_MESSAGE,
  PLAY_KEY_MESSAGE,
  readPageLinks,
  reverseTransition,
  setPageLink,
} from "@/lib/prototypeFlow";

const read = (path: string) => readFileSync(path, "utf8");

describe("prototype flow wiring", () => {
  it("validates ownership and membership when saving the flow", () => {
    const source = read("app/api/projects/[projectId]/prototype/route.ts");

    expect(source.includes("getRequestSessionUser")).toBe(true);
    expect(source.includes("readJsonBodyWithLimit")).toBe(true);
    expect(source.includes("parseFlowInput")).toBe(true);
    expect(source.includes("upsertPrototypeFlowForProject")).toBe(true);
    expect(source.includes("getPrototypeFlowForProject")).toBe(true);
  });

  it("saves the flow from the dialog and opens the prototype route", () => {
    const source = read("components/PrototypeFlowDialog.tsx");

    expect(source.includes("`/api/projects/${wireId}/prototype`")).toBe(true);
    expect(source.includes("method: \"PUT\"")).toBe(true);
    expect(source.includes("startPageId: flowStartId")).toBe(true);
    expect(source.includes("`/wire/${wireId}/prototype`")).toBe(true);
  });

  it("loads the persisted flow server-side with device types", () => {
    const source = read("app/(app)/wire/[id]/prototype/page.tsx");

    expect(source.includes("getPrototypeFlowForProject")).toBe(true);
    expect(source.includes("getProjectPlaybackForUser")).toBe(true);
    expect(source.includes("getServerSessionUser")).toBe(true);
    expect(source.includes("initialPageIndex")).toBe(true);
  });

  it("renders the viewer with flow navigation and device switching", () => {
    const source = read("components/PrototypeViewer.tsx");

    expect(source.includes('deviceOverride ?? currentPage.deviceType')).toBe(true);
    expect(source.includes("ArrowRight")).toBe(true);
    expect(source.includes("ArrowLeft")).toBe(true);
    expect(source.includes("sanitizeIframeHtml")).toBe(true);
    expect(source.includes("DEVICE_WIDTHS")).toBe(true);
  });

  it("opens the play view from the editor", () => {
    const source = read("components/ProjectChrome.tsx");

    expect(source.includes("href={`/wire/${projectId}/prototype`}")).toBe(true);
  });
});

describe("parseFlowInput", () => {
  it("accepts an ordered list and a start screen inside it", () => {
    expect(parseFlowInput(["a", "b"], "b")).toEqual({ ok: true, pageIds: ["a", "b"], startPageId: "b" });
    expect(parseFlowInput(["a"], undefined)).toEqual({ ok: true, pageIds: ["a"], startPageId: null });
  });

  it("rejects an empty list, repeats, and a start screen outside the list", () => {
    expect(parseFlowInput([], null).ok).toBe(false);
    expect(parseFlowInput(["a", "a"], null)).toEqual({ ok: false, error: "pageIds must not contain duplicates." });
    expect(parseFlowInput(["a"], "b")).toEqual({ ok: false, error: "startPageId must be one of pageIds." });
  });
});

describe("findNavigationMismatches", () => {
  const nav = (...labels: string[]) =>
    `<html><body><nav>${labels.map((label) => `<a href="#">${label}</a>`).join("")}</nav></body></html>`;

  it("reports the screen whose nav differs from the rest", () => {
    const lines = findNavigationMismatches([
      { title: "Home", deviceType: "desktop", html: nav("Home", "Pricing", "Docs") },
      { title: "Pricing", deviceType: "desktop", html: nav("Home", "Pricing", "Docs") },
      { title: "Docs", deviceType: "desktop", html: nav("Home", "Docs") },
    ]);
    expect(lines).toEqual([
      '"Docs" (desktop) has Home, Docs; 2 other screens use Home, Pricing, Docs.',
    ]);
  });

  it("reads a header when there is no nav and flags a screen without either", () => {
    const lines = findNavigationMismatches([
      { title: "A", deviceType: "desktop", html: '<header><a href="#"><span>Shop</span> &amp; more</a></header>' },
      { title: "B", deviceType: "desktop", html: '<header><a href="#">Shop &amp; more</a></header>' },
      { title: "C", deviceType: "desktop", html: "<main>No nav</main>" },
    ]);
    expect(lines).toEqual(['"C" (desktop) has no <nav> or <header>; 2 other screens use Shop & more.']);
  });

  it("compares desktop and mobile apart and ignores artboards", () => {
    expect(
      findNavigationMismatches([
        { title: "Desktop", deviceType: "desktop", html: nav("Home", "Pricing") },
        { title: "Mobile", deviceType: "mobile", html: nav("Menu") },
        { title: "Logo", deviceType: "vector", html: "<svg></svg>" },
      ]),
    ).toEqual([]);
  });
});

describe("page links", () => {
  const html =
    '<html><body><nav data-wirely-id="n1"><a href="#" data-wirely-id="a1">Pricing</a>' +
    '<a href="#" data-wirely-id="a2">Docs</a></nav></body></html>';

  it("links an element to a page and reads the link back with its text", () => {
    const linked = setPageLink(html, "a1", "page-2") ?? "";
    expect(linked).toContain(`<a href="#" data-wirely-id="a1" ${PAGE_LINK_ATTRIBUTE}="page-2">`);
    expect(readPageLinks(linked)).toEqual([
      { nodeId: "a1", targetPageId: "page-2", transition: "instant", action: "navigate", label: "Pricing" },
    ]);
  });

  it("retargets an existing link instead of adding a second one", () => {
    const linked = setPageLink(setPageLink(html, "a1", "page-2") ?? "", "a1", "page-3") ?? "";
    expect(readPageLinks(linked)).toEqual([
      { nodeId: "a1", targetPageId: "page-3", transition: "instant", action: "navigate", label: "Pricing" },
    ]);
  });

  it("removes a link with a null target, leaving the element as it was", () => {
    const linked = setPageLink(html, "a2", "page-2") ?? "";
    expect(setPageLink(linked, "a2", null)).toBe(html);
    expect(readPageLinks(html)).toEqual([]);
  });

  it("returns null for an element that is not on the page", () => {
    expect(setPageLink(html, "zz", "page-2")).toBeNull();
  });

  it("resolves a node id from the outline on a page saved without ids", () => {
    // get_page_outline stamps ids on the fly, so link_element has to stamp the same way.
    const unstamped = '<html><body><main><a href="#">Start</a></main></body></html>';
    const id = /<a data-wirely-id="([a-z0-9]+)"/.exec(stampNodeIds(unstamped))?.[1] ?? "";
    expect(readPageLinks(setPageLink(unstamped, id, "page-2") ?? "")).toEqual([
      { nodeId: id, targetPageId: "page-2", transition: "instant", action: "navigate", label: "Start" },
    ]);
  });

  it("survives the sanitizer and is stripped from exported HTML", () => {
    const linked = setPageLink(html, "a1", "page-2") ?? "";
    expect(readPageLinks(sanitizeIframeHtml(linked))).toHaveLength(1);
    expect(stripWirelyArtifacts(linked)).not.toContain(PAGE_LINK_ATTRIBUTE);
  });

  it("stores a transition next to the link and drops it for instant, on unlink, and on export", () => {
    const sliding = setPageLink(html, "a1", "page-2", { transition: "slide-left" }) ?? "";
    expect(sliding).toContain(`${PAGE_LINK_ATTRIBUTE}="page-2" ${PAGE_TRANSITION_ATTRIBUTE}="slide-left">`);
    expect(readPageLinks(sliding)[0].transition).toBe("slide-left");
    expect(stripWirelyArtifacts(sliding)).not.toContain(PAGE_TRANSITION_ATTRIBUTE);
    expect(setPageLink(sliding, "a1", "page-2")).not.toContain(PAGE_TRANSITION_ATTRIBUTE);
    expect(setPageLink(sliding, "a1", null)).toBe(html);
  });
});

describe("parsePageTransition", () => {
  it("keeps a known transition and reads anything else as instant", () => {
    expect(parsePageTransition("dissolve")).toBe("dissolve");
    expect(parsePageTransition("slide-right")).toBe("slide-right");
    expect(parsePageTransition("spin")).toBe("instant");
    expect(parsePageTransition(null)).toBe("instant");
  });

  it("reverses a slide for going back and keeps the others", () => {
    expect(reverseTransition("slide-left")).toBe("slide-right");
    expect(reverseTransition("slide-right")).toBe("slide-left");
    expect(reverseTransition("dissolve")).toBe("dissolve");
    expect(reverseTransition("instant")).toBe("instant");
  });
});

describe("back links", () => {
  const html = '<html><body><button data-wirely-id="b1">Back</button></body></html>';

  it("stores back as the target and reads it back", () => {
    const linked = setPageLink(html, "b1", BACK_TARGET) ?? "";
    expect(readPageLinks(linked)).toEqual([
      { nodeId: "b1", targetPageId: BACK_TARGET, transition: "instant", action: "navigate", label: "Back" },
    ]);
  });

  it("rejects a transition on a back link and accepts one on a page link", () => {
    expect(linkOptionsError(BACK_TARGET, {})).toBeNull();
    expect(linkOptionsError(BACK_TARGET, { transition: "instant" })).toBeNull();
    expect(linkOptionsError(BACK_TARGET, { transition: "dissolve" })).toContain("leave transition out");
    expect(linkOptionsError("page-2", { transition: "slide-left" })).toBeNull();
  });
});

describe("overlay links", () => {
  const html =
    '<html><body><button data-wirely-id="o1">Filters</button><button data-wirely-id="c1">Done</button></body></html>';

  it("stores the overlay action next to the link and drops it for navigate, on unlink, and on export", () => {
    const linked = setPageLink(html, "o1", "page-2", { action: "overlay" }) ?? "";
    expect(linked).toContain(`${PAGE_LINK_ATTRIBUTE}="page-2" ${PAGE_ACTION_ATTRIBUTE}="overlay">`);
    expect(readPageLinks(linked)[0].action).toBe("overlay");
    expect(stripWirelyArtifacts(linked)).not.toContain(PAGE_ACTION_ATTRIBUTE);
    expect(setPageLink(linked, "o1", "page-2")).not.toContain(PAGE_ACTION_ATTRIBUTE);
    expect(setPageLink(linked, "o1", null)).toBe(html);
  });

  it("stores close as the target", () => {
    expect(readPageLinks(setPageLink(html, "c1", CLOSE_TARGET) ?? "")[0].targetPageId).toBe(CLOSE_TARGET);
  });

  it("reads an unknown action as navigate", () => {
    expect(parsePageAction("overlay")).toBe("overlay");
    expect(parsePageAction("popup")).toBe("navigate");
    expect(parsePageAction(null)).toBe("navigate");
  });

  it("rejects options that back, close, and overlays cannot use", () => {
    expect(linkOptionsError(CLOSE_TARGET, {})).toBeNull();
    expect(linkOptionsError("page-2", { action: "overlay" })).toBeNull();
    expect(linkOptionsError(BACK_TARGET, { action: "overlay" })).toBe("A back link cannot open an overlay.");
    expect(linkOptionsError(CLOSE_TARGET, { action: "overlay" })).toBe("A close link cannot open an overlay.");
    expect(linkOptionsError(CLOSE_TARGET, { transition: "dissolve" })).toBe("A close link takes no transition.");
    expect(linkOptionsError("page-2", { action: "overlay", transition: "slide-left" })).toContain(
      "leave transition out",
    );
  });
});

describe("addPlayScript", () => {
  // Runs a page with the play script in jsdom. In a top-level window `parent`
  // is the window itself, so its postMessage stands in for the viewer's.
  const play = (body: string) => {
    const messages: unknown[] = [];
    const dom = new JSDOM(addPlayScript(`<html><body>${body}</body></html>`), {
      runScripts: "dangerously",
      beforeParse: (window) => {
        window.postMessage = (message: unknown) => messages.push(message);
      },
    });
    const click = (selector: string) => {
      const event = new dom.window.MouseEvent("click", { bubbles: true, cancelable: true });
      dom.window.document.querySelector(selector)!.dispatchEvent(event);
      return event;
    };
    return { dom, messages, click };
  };
  const page = `<a id="hot" href="/pricing" ${PAGE_LINK_ATTRIBUTE}="page-2"><span id="inner">See pricing</span></a>
    <a id="away" href="https://example.com">Docs</a><a id="hash" href="#faq">FAQ</a><p id="text">Hi</p>`;

  it("sends the hotspot's target page when anything inside it is clicked", () => {
    const { messages, click } = play(page);
    expect(click("#inner").defaultPrevented).toBe(true);
    expect(messages).toEqual([{ type: PLAY_GOTO_MESSAGE, pageId: "page-2", transition: null, action: null }]);
  });

  it("sends the hotspot's transition with its target", () => {
    const { messages, click } = play(
      `<button id="go" ${PAGE_LINK_ATTRIBUTE}="page-3" ${PAGE_TRANSITION_ATTRIBUTE}="dissolve">Go</button>`,
    );
    click("#go");
    expect(messages).toEqual([{ type: PLAY_GOTO_MESSAGE, pageId: "page-3", transition: "dissolve", action: null }]);
  });

  it("sends back as the target of a back hotspot", () => {
    const { messages, click } = play(`<button id="back" ${PAGE_LINK_ATTRIBUTE}="${BACK_TARGET}">Back</button>`);
    click("#back");
    expect(messages).toEqual([{ type: PLAY_GOTO_MESSAGE, pageId: BACK_TARGET, transition: null, action: null }]);
  });

  it("sends the overlay action and the close target", () => {
    const { messages, click } = play(
      `<button id="open" ${PAGE_LINK_ATTRIBUTE}="page-4" ${PAGE_ACTION_ATTRIBUTE}="overlay">Filters</button>` +
        `<button id="close" ${PAGE_LINK_ATTRIBUTE}="${CLOSE_TARGET}">Done</button>`,
    );
    click("#open");
    click("#close");
    expect(messages).toEqual([
      { type: PLAY_GOTO_MESSAGE, pageId: "page-4", transition: null, action: "overlay" },
      { type: PLAY_GOTO_MESSAGE, pageId: CLOSE_TARGET, transition: null, action: null },
    ]);
  });

  it("cancels every click outside a hotspot, including hash links and page handlers", () => {
    const { dom, messages, click } = play(
      `${page}<button id="btn" onclick="document.body.dataset.ran='1'">Go</button>`,
    );
    expect(click("#away").defaultPrevented).toBe(true);
    expect(click("#hash").defaultPrevented).toBe(true);
    expect(click("#btn").defaultPrevented).toBe(true);
    expect(dom.window.document.body.dataset.ran).toBeUndefined();
    expect(messages).toEqual([]);
  });

  it("runs ahead of the page's own window listeners", () => {
    const { dom, click } = play(
      `${page}<script>window.addEventListener("click",function(){document.body.dataset.ran="1"},true)</script>`,
    );
    click("#text");
    expect(dom.window.document.body.dataset.ran).toBeUndefined();
  });

  it("keeps presses outside a hotspot from page handlers without cancelling them", () => {
    const { dom } = play(page);
    const seen: string[] = [];
    const press = (selector: string) => {
      const target = dom.window.document.querySelector(selector)!;
      target.addEventListener("pointerdown", () => seen.push(selector));
      const event = new dom.window.MouseEvent("pointerdown", { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    expect(press("#text").defaultPrevented).toBe(false);
    press("#inner");
    expect(seen).toEqual(["#inner"]);
  });

  it("outlines the hotspots after a missed click, then clears the outline", async () => {
    const { dom, click } = play(page);
    const root = dom.window.document.documentElement;
    click("#text");
    expect(root.classList.contains("wirely-hint")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(root.classList.contains("wirely-hint")).toBe(false);
  });

  it("shows no outline on a page without hotspots", () => {
    const { dom, click } = play('<p id="text">Hi</p>');
    click("#text");
    expect(dom.window.document.documentElement.classList.contains("wirely-hint")).toBe(false);
  });

  it("forwards arrow keys to the viewer and ignores other keys", () => {
    const { dom, messages } = play(page);
    for (const key of ["ArrowRight", "a", "ArrowLeft"]) {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key }));
    }
    expect(messages).toEqual([
      { type: PLAY_KEY_MESSAGE, key: "ArrowRight" },
      { type: PLAY_KEY_MESSAGE, key: "ArrowLeft" },
    ]);
  });
});
