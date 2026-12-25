import { afterEach, describe, expect, it } from "bun:test";
import { toast } from "@/components/ui/sonner";
import { htmlHistory } from "@/lib/htmlHistory";
import { getNodeText, setNodeText, stampNodeIds } from "@/lib/pageNodes";
import { insertNode, removeNode } from "@/lib/pageTree";
import { createPixelGrid, pixelGridToHtml, readPixelGrid, writePixelGrid } from "@/lib/pixelArt";
import {
  applyPartToAllCopies,
  commitPageEdit,
  commitPagesEdit,
  copySelectedElement,
  createAssetPage,
  detachSelectedCopy,
  insertComponent,
  pasteElement,
  resetCopy,
} from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

const asset = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Photo", width: 400, height: 300 };
const realFetch = globalThis.fetch;

/** A server that answers the page create with `status`, recording every request. */
const fakeServer = (status: number) => {
  const requests: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    requests.push({ method: init?.method ?? "GET", url, body });
    if (status !== 201) return new Response(null, { status });
    return Response.json({ page: { id: "dropped", htmlContent: body?.htmlContent } }, { status });
  }) as typeof fetch;
  return requests;
};

const resetStore = () =>
  useEditorStore.setState({
    ...useEditorStore.getInitialState(),
    pages: [{ id: "page-1", title: "Page 1", sections: [], tabId: "tab-home" }],
    pageStackOrder: ["page-1"],
  });

afterEach(() => {
  globalThis.fetch = realFetch;
  resetStore();
});

const pageIds = () => useEditorStore.getState().pages.map((page) => page.id);

/** Paints one cell, as the pixel pen saves it. */
const paintCell = (index: number, color: string) => (html: string) => {
  const grid = readPixelGrid(html);
  if (grid?.width !== 8) return null;
  grid.cells[index] = color;
  return writePixelGrid(html, grid);
};

/** A server holding one page. It saves only onto the HTML it holds, and answers its first save last. */
const sharedServer = (html: string) => {
  const server = { html, saves: 0 };
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PATCH") throw new Error("Only saves are expected.");
    const [page] = (JSON.parse(String(init.body)) as { pages: Array<{ htmlContent: string; expectedHtmlContent: string }> }).pages;
    server.saves += 1;
    await new Promise((resolve) => setTimeout(resolve, server.saves === 1 ? 30 : 1));
    if (page.expectedHtmlContent !== server.html) return Response.json({ htmlContent: server.html }, { status: 409 });
    server.html = page.htmlContent;
    return Response.json({ success: true });
  }) as typeof fetch;
  return server;
};

const settle = async () => {
  while (useEditorStore.getState().pendingSaveCount > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 5));
};

describe("two people editing one frame", () => {
  const PAGE = '<h1 data-wirely-id="t1">Title</h1><p data-wirely-id="p1">Text</p>';
  const setTitle = (html: string) => setNodeText(html, "t1", "Mine");
  const open = () => {
    resetStore();
    useEditorStore.getState().setPageHtml("page-1", PAGE);
  };

  it("keeps both changes when they touch different elements", async () => {
    open();
    const server = sharedServer(PAGE.replace("Text", "Theirs"));
    commitPageEdit("project", "page-1", setTitle);
    await settle();
    expect(server.html).toContain(">Mine<");
    expect(server.html).toContain(">Theirs<");
    expect(useEditorStore.getState().pages[0].iframeHtml).toBe(server.html);
  });

  it("keeps both changes on a page whose elements never got ids", async () => {
    const plain = "<h1>Title</h1><p>Text</p>";
    resetStore();
    useEditorStore.getState().setPageHtml("page-1", plain);
    const titleId = /data-wirely-id="([^"]+)"/.exec(stampNodeIds(plain))![1];
    const server = sharedServer("<h1>Title</h1><p>Theirs</p>");
    commitPageEdit("project", "page-1", (html) => setNodeText(html, titleId, "Mine"));
    await settle();
    expect(server.html).toContain(">Mine</h1>");
    expect(server.html).toContain(">Theirs</p>");
  });

  it("keeps the id of an element it added, which is what is picked", async () => {
    open();
    const server = sharedServer(PAGE.replace("Text", "Theirs"));
    let picked = "";
    const next = commitPageEdit("project", "page-1", (html) => {
      const result = insertNode(html, "p1", "after", "<p>New</p>");
      picked ||= result!.newId!;
      return result!.html;
    });
    expect(next).toContain(`data-wirely-id="${picked}"`);
    await settle();
    expect(server.html).toContain(">Theirs<");
    expect(getNodeText(server.html, picked)).toBe("New");
  });

  it("undoes a merged edit and leaves the other person's", async () => {
    open();
    const server = sharedServer(PAGE.replace("Text", "Theirs"));
    commitPageEdit("project", "page-1", setTitle);
    await settle();
    const undone = htmlHistory.step("undo", () => useEditorStore.getState().pages[0].iframeHtml);
    if (!undone || undone === "stale") throw new Error("nothing to undo");
    expect(undone[0].html).toContain(">Title<");
    expect(undone[0].html).toContain(">Theirs<");
    expect(server.saves).toBe(2);
  });

  it("undoes two quick edits one by one after both were merged", async () => {
    open();
    sharedServer(PAGE.replace("Text", "Theirs"));
    commitPageEdit("project", "page-1", setTitle);
    commitPageEdit("project", "page-1", (html) => setNodeText(html, "t1", "Mine again"));
    await settle();
    const titles = [];
    for (let step = 0; step < 2; step += 1) {
      const undone = htmlHistory.step("undo", () => useEditorStore.getState().pages[0].iframeHtml);
      if (!undone || undone === "stale") throw new Error("nothing to undo");
      useEditorStore.getState().setPageHtml("page-1", undone[0].html);
      titles.push(getNodeText(undone[0].html, "t1"));
      expect(undone[0].html).toContain(">Theirs<");
    }
    expect(titles).toEqual(["Mine", "Title"]);
  });

  it("shows the other person's version when the change no longer fits", async () => {
    open();
    const server = sharedServer("<main>Rewritten</main>");
    commitPageEdit("project", "page-1", setTitle);
    await settle();
    expect(server.html).toBe("<main>Rewritten</main>");
    expect(useEditorStore.getState().pages[0].iframeHtml).toBe("<main>Rewritten</main>");
  });

  it("never writes a whole older page over a newer one", async () => {
    open();
    const server = sharedServer(PAGE.replace("Text", "Theirs"));
    commitPageEdit("project", "page-1", () => PAGE.replace("Title", "Undone"), { record: false, canRepeat: false });
    await settle();
    expect(server.html).toBe(PAGE.replace("Text", "Theirs"));
  });
});

describe("drawing on a sprite", () => {
  const blank = pixelGridToHtml(createPixelGrid(8, 8));
  const spriteServer = () => sharedServer(blank);

  const openSprite = () => {
    resetStore();
    useEditorStore.getState().setPageHtml("page-1", blank);
  };

  it("keeps every quick stroke, in order", async () => {
    openSprite();
    const server = spriteServer();
    commitPageEdit("project", "page-1", paintCell(0, "#ff0000"));
    commitPageEdit("project", "page-1", paintCell(1, "#00ff00"));
    commitPageEdit("project", "page-1", paintCell(0, "#0000ff"));
    await settle();
    expect(readPixelGrid(server.html)!.cells.slice(0, 3)).toEqual(["#0000ff", "#00ff00", null]);
  });

  it("keeps what an agent drew since the editor last looked", async () => {
    openSprite();
    const server = spriteServer();
    server.html = paintCell(63, "#abcdef")(blank)!;
    commitPageEdit("project", "page-1", paintCell(0, "#ff0000"));
    commitPageEdit("project", "page-1", paintCell(1, "#00ff00"));
    await settle();
    const { cells } = readPixelGrid(server.html)!;
    expect([cells[0], cells[1], cells[63]]).toEqual(["#ff0000", "#00ff00", "#abcdef"]);
    expect(useEditorStore.getState().pages[0].iframeHtml).toBe(server.html);
  });

  it("drops the stroke and shows the new sprite when an agent replaced it", async () => {
    openSprite();
    const server = spriteServer();
    server.html = pixelGridToHtml(createPixelGrid(16, 16));
    commitPageEdit("project", "page-1", paintCell(0, "#ff0000"));
    await settle();
    expect(readPixelGrid(server.html)!.cells[0]).toBeNull();
    expect(useEditorStore.getState().pages[0].iframeHtml).toBe(server.html);
  });
});

describe("createAssetPage", () => {
  it("creates the page with its image in a single request", async () => {
    resetStore();
    const requests = fakeServer(201);
    await createAssetPage("project", asset, { x: 0, y: 0 });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("POST");
    expect(String(requests[0].body?.htmlContent)).toContain(`/api/assets/${asset.id}`);
    expect(pageIds()).toEqual(["page-1", "dropped"]);
  });

  it("adds no page when the create fails", async () => {
    resetStore();
    const requests = fakeServer(500);
    await createAssetPage("project", asset, { x: 0, y: 0 });
    expect(requests).toHaveLength(1);
    expect(pageIds()).toEqual(["page-1"]);
  });
});

describe("commitPagesEdit", () => {
  /** A server whose save fails once `fail` is called, so the test can act while it is in flight. */
  const failingServer = () => {
    let fail = () => {};
    globalThis.fetch = (() =>
      new Promise<Response>((resolve) => {
        fail = () => resolve(new Response(null, { status: 500 }));
      })) as unknown as typeof fetch;
    return () => fail();
  };

  const twoPages = () =>
    useEditorStore.setState({
      ...useEditorStore.getInitialState(),
      pages: [
        { id: "source", title: "Source", sections: [], tabId: "tab-home", iframeHtml: "<p>moved</p>" },
        { id: "target", title: "Target", sections: [], tabId: "tab-home", iframeHtml: "<div></div>" },
      ],
      pageStackOrder: ["source", "target"],
    });
  const htmlOf = (pageId: string) => useEditorStore.getState().pages.find((page) => page.id === pageId)?.iframeHtml;
  const move = () =>
    commitPagesEdit("project", { source: () => "<p></p>", target: () => "<div>moved</div>" }, { record: false });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("saves both pages only if they still hold the HTML the move started from", async () => {
    twoPages();
    const requests = fakeServer(200);
    move();
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].body?.pages).toEqual([
      { id: "source", htmlContent: "<p></p>", expectedHtmlContent: "<p>moved</p>" },
      { id: "target", htmlContent: "<div>moved</div>", expectedHtmlContent: "<div></div>" },
    ]);
  });

  it("puts every page back when a save fails", async () => {
    twoPages();
    const fail = failingServer();
    move();
    fail();
    await settle();
    expect(htmlOf("source")).toBe("<p>moved</p>");
    expect(htmlOf("target")).toBe("<div></div>");
  });

  it("keeps the moved element when one page was edited again before the save failed", async () => {
    twoPages();
    const fail = failingServer();
    move();
    useEditorStore.getState().setPageHtml("source", "<p>later edit</p>");
    fail();
    await settle();
    expect(htmlOf("source")).toBe("<p>later edit</p>");
    expect(htmlOf("target")).toBe("<div>moved</div>");
  });
});

describe("linked components", () => {
  const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const nav = {
    id,
    name: "Nav",
    version: 1,
    codePath: null,
    html: '<nav data-wirely-id="aa"><a data-wirely-id="bb">Home</a></nav>',
  };
  const copy = (label: string) =>
    `<nav data-wirely-id="n1" data-wirely-component="${id}:1" data-wirely-part="aa"><a data-wirely-id="a1" data-wirely-part="bb">${label}</a></nav>`;

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  const open = (html: string, nodeId: string | null = null) =>
    useEditorStore.setState({
      ...useEditorStore.getInitialState(),
      pages: [
        { id: "page-1", title: "Page 1", sections: [], tabId: "tab-home", iframeHtml: html },
        { id: "page-2", title: "Page 2", sections: [], tabId: "tab-home", iframeHtml: '<p data-wirely-id="p2">Two</p>' },
      ],
      pageStackOrder: ["page-1", "page-2"],
      focusedPageId: "page-1",
      components: [nav],
      selectedNode: nodeId ? { pageId: "page-1", nodeId, tag: "a", color: null, background: null } : null,
    });
  const htmlOf = (pageId = "page-1") =>
    useEditorStore.getState().pages.find((page) => page.id === pageId)?.iframeHtml;
  const removeLink = (record: boolean) =>
    commitPageEdit("project", "page-1", (html) => removeNode(html, "a1"), { record });

  it("refuses an edit that changes the layout inside a copy", async () => {
    open(copy("Home"));
    const requests = fakeServer(200);
    expect(removeLink(true)).toBeNull();
    await settle();
    expect(htmlOf()).toBe(copy("Home"));
    expect(requests).toHaveLength(0);
  });

  it("lets undo put an earlier layout back", () => {
    open(copy("Home"));
    fakeServer(200);
    expect(removeLink(false)).toBe(
      `<nav data-wirely-id="n1" data-wirely-component="${id}:1" data-wirely-part="aa"></nav>`,
    );
  });

  it("inserts a copy after the whole copy that holds the pick", () => {
    open(copy("Home"), "a1");
    fakeServer(200);
    insertComponent("project", nav);
    const newId = useEditorStore.getState().selectedNode?.nodeId;
    expect(htmlOf()?.startsWith(`${copy("Home")}<nav`)).toBe(true);
    expect(htmlOf()?.replace(/ data-wirely-id="[^"]*"/g, "")).toBe(
      `<nav data-wirely-component="${id}:1" data-wirely-part="aa"><a data-wirely-part="bb">Home</a></nav>`.repeat(2),
    );
    expect(newId).not.toBe("n1");
    expect(htmlOf()).toContain(`data-wirely-id="${newId}"`);
  });

  it("detaches the picked copy and keeps its markup", () => {
    open(copy("Home"), "a1");
    fakeServer(200);
    detachSelectedCopy("project");
    expect(htmlOf()).toBe(
      '<nav data-wirely-id="n1" data-wirely-part="aa"><a data-wirely-id="a1" data-wirely-part="bb">Home</a></nav>',
    );
  });

  it("resets the picked copy to its component", () => {
    open(copy("Start"), "a1");
    fakeServer(200);
    resetCopy("project");
    expect(htmlOf()).toContain(">Home</a></nav>");
    expect(htmlOf()).not.toContain("Start");
    expect(htmlOf()).toContain(`<nav data-wirely-id="n1" data-wirely-component="${id}:1"`);
  });

  it("keeps a copy linked when its root is pasted on another frame", () => {
    open(copy("Home"), "n1");
    fakeServer(200);
    expect(copySelectedElement("project", false)).toBe(true);
    useEditorStore.setState({ selectedNode: null, focusedPageId: "page-2" });
    pasteElement("project");
    expect(htmlOf("page-2")?.replace(/ data-wirely-id="[^"]*"/g, "")).toBe(
      `<p>Two</p><nav data-wirely-component="${id}:1" data-wirely-part="aa"><a data-wirely-part="bb">Home</a></nav>`,
    );
  });

  /** Answers component changes as the server does, and records what is sent. */
  const componentServer = (onChange?: () => void) => {
    const versions = [nav.html];
    const sent: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      if (!url.includes("/components/")) return Response.json({});
      onChange?.();
      versions.push(typeof body.restoreVersion === "number" ? versions[body.restoreVersion - 1] : nav.html.replace("Home", "Start"));
      const version = versions.length;
      return Response.json({
        component: { ...nav, version, html: versions[version - 1] },
        previous: { version: version - 1, html: versions[version - 2] },
        pageCount: 2,
        stale: [],
        unlinked: [],
      });
    }) as typeof fetch;
    return sent;
  };
  const labels = () =>
    ["page-1", "page-2"].map((pageId) => /<a [^>]*>([^<]*)</.exec(htmlOf(pageId) ?? "")?.[1]);
  /** Runs Apply and returns its toast's Undo. */
  const applyWithUndo = async () => {
    const success = toast.success;
    let undo = async () => {};
    toast.success = ((_message: unknown, options: { action: { onClick: () => void } }) => {
      undo = async () => {
        options.action.onClick();
        for (let turn = 0; turn < 5; turn += 1) await settle();
      };
      return 0;
    }) as unknown as typeof toast.success;
    await applyPartToAllCopies("project");
    toast.success = success;
    return undo;
  };

  it("shows an applied element on every frame, and undoes it without the copies' own text", async () => {
    open(copy("Start"), "a1");
    useEditorStore.getState().setPageHtml("page-2", copy("Home"));
    const sent = componentServer();
    const undo = await applyWithUndo();
    expect(sent[0]).toEqual({ copyHtml: copy("Start"), partKey: "bb" });
    expect(labels()).toEqual(["Start", "Start"]);
    expect(useEditorStore.getState().components[0].version).toBe(2);

    await undo();
    expect(sent[1]).toEqual({ restoreVersion: 1 });
    expect(labels()).toEqual(["Start", "Home"]);
    expect(useEditorStore.getState().pendingSaveCount).toBe(0);
  });

  it("leaves a frame alone when its copy is older than any version the editor has", async () => {
    open(copy("Start").replace(":1\"", ":2\""), "a1");
    const old = copy("Home").replace("<a ", '<i data-wirely-id="x1" data-wirely-part="cc"></i><a ');
    useEditorStore.setState({ components: [{ ...nav, version: 2 }] });
    useEditorStore.getState().setPageHtml("page-2", old);
    globalThis.fetch = (async () =>
      Response.json({
        component: { ...nav, version: 3, html: nav.html.replace("Home", "Start") },
        previous: { version: 2, html: nav.html },
        pageCount: 2,
        stale: [],
        unlinked: [],
      })) as unknown as typeof fetch;
    await applyWithUndo();
    expect(htmlOf()).toContain(`${id}:3`);
    expect(htmlOf("page-2")).toBe(old);
  });

  it("keeps an edit made while the undo runs", async () => {
    open(copy("Start"), "a1");
    let isUndoing = false;
    componentServer(() => {
      if (isUndoing) commitPageEdit("project", "page-1", (html) => html.replace("Start", "Newer"));
    });
    const undo = await applyWithUndo();
    isUndoing = true;
    await undo();
    expect(labels()[0]).toBe("Newer");
  });

  it("applies the element that was picked, even when another is picked before its save lands", async () => {
    open(copy("Start"), "a1");
    const sent: unknown[] = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ component: nav, previous: null, pageCount: 0, stale: [], unlinked: [] });
    }) as typeof fetch;
    useEditorStore.getState().beginSaving();
    const applied = applyPartToAllCopies("project");
    useEditorStore.setState({
      selectedNode: { pageId: "page-2", nodeId: "p2", tag: "p", color: null, background: null },
    });
    useEditorStore.getState().endSaving();
    await applied;
    expect(sent).toEqual([{ copyHtml: copy("Start"), partKey: "bb" }]);
  });

  it("leaves the updated pages to the poll when a save started meanwhile", async () => {
    open(copy("Start"), "a1");
    useEditorStore.getState().setPageHtml("page-2", copy("Home"));
    globalThis.fetch = (async () => {
      useEditorStore.getState().beginSaving();
      useEditorStore.getState().endSaving();
      return Response.json({
        component: { ...nav, version: 2, html: nav.html.replace("Home", "Start") },
        previous: { version: 1, html: nav.html },
        pageCount: 0,
        stale: [],
        unlinked: [],
      });
    }) as unknown as typeof fetch;
    await applyPartToAllCopies("project");
    expect(htmlOf("page-2")).toBe(copy("Home"));
  });
});
