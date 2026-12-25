import { describe, expect, it } from "bun:test";
import {
  type ComponentSource,
  describeComponentWrite,
  detachCopy,
  extendHistory,
  findBrokenCopy,
  findCopy,
  listCopies,
  prepareComponent,
  pushPart,
  renderFirstCopy,
  syncComponents,
} from "@/lib/components";
import { setNodeColor, setNodeStyle, setNodeText, stampNodeIds } from "@/lib/pageNodes";
import { duplicateNode, removeNode } from "@/lib/pageTree";

const ID = "3f2b8c1e-0000-4000-8000-000000000001";
const NAV =
  '<nav class="nav" data-wirely-id="root"><a data-wirely-id="home" href="/">Home</a>' +
  '<a data-wirely-id="price" class="text-gray-500" href="/pricing">Pricing</a></nav>';

const component = (html = NAV, version = 1, history: ComponentSource["history"] = []): ComponentSource => ({
  id: ID,
  name: "Nav",
  version,
  html,
  history,
});
const next = (html: string) => component(html, 2, [{ version: 1, html: NAV }]);
const page = (body: string) => `<!doctype html><html><head></head><body>${body}<main>Hi</main></body></html>`;
const filled = () => stampNodeIds(syncComponents(page('<div data-wirely-component="nav"></div>'), [component()]));
const nodeFor = (html: string, partKey: string) =>
  new RegExp(`data-wirely-id="([^"]+)"[^>]*data-wirely-part="${partKey}"`).exec(html)?.[1] ?? "missing";
/** The page without generated ids, so the markup can be compared as written. */
const plain = (html: string) => html.replace(/ data-wirely-(?:id|part|component)="[^"]*"/g, "");
const must = <T>(value: T | null): T => {
  if (value === null) throw new Error("expected a value");
  return value;
};

describe("syncComponents", () => {
  it("fills an empty placeholder by name, ignoring case", () => {
    const html = syncComponents(page('<div data-wirely-component="NAV"> </div>'), [component()]);
    expect(plain(html)).toBe(
      page('<nav class="nav"><a href="/">Home</a><a class="text-gray-500" href="/pricing">Pricing</a></nav>'),
    );
    expect(listCopies(html).map(({ componentId, version }) => ({ componentId, version }))).toEqual([
      { componentId: ID, version: 1 },
    ]);
  });

  it("changes nothing the second time", () => {
    const html = filled();
    expect(syncComponents(html, [component()])).toBe(html);
    const updated = syncComponents(html, [next(NAV.replace("Home", "Start"))]);
    expect(syncComponents(updated, [next(NAV.replace("Home", "Start"))])).toBe(updated);
  });

  it("updates a copy and keeps the text, link, and active state changed in it", () => {
    let html = filled();
    html = must(setNodeText(html, nodeFor(html, "home"), "Overview"));
    html = html.replace('class="text-gray-500"', 'class="text-gray-500 active" aria-current="page"');
    const restyled = NAV.replace('class="nav"', 'class="nav wide"')
      .replace('class="text-gray-500"', 'class="text-gray-500 underline"')
      .replace("/pricing", "/plans");

    expect(plain(syncComponents(html, [next(restyled)]))).toBe(
      page(
        '<nav class="nav wide"><a href="/">Overview</a>' +
          '<a class="text-gray-500 underline active" href="/plans" aria-current="page">Pricing</a></nav>',
      ),
    );
  });

  it("lets a color set on the copy win over a recolored component", () => {
    const html = filled();
    const colored = must(setNodeColor(html, nodeFor(html, "price"), "text", "#ff0000"));
    const synced = syncComponents(colored, [next(NAV.replace("text-gray-500", "text-zinc-400 font-bold"))]);
    expect(synced).toContain('class="font-bold text-[#ff0000]"');
  });

  it("merges inline styles one declaration at a time", () => {
    const styled = NAV.replace('class="nav"', 'style="gap: 8px; color: red"');
    const start = stampNodeIds(syncComponents(page('<div data-wirely-component="Nav"></div>'), [component(styled)]));
    const wider = must(setNodeStyle(start, nodeFor(start, "root"), "gap", "20px"));
    const synced = syncComponents(wider, [
      component(styled.replace("color: red", "color: blue"), 2, [{ version: 1, html: styled }]),
    ]);
    expect(synced).toContain('style="gap: 20px; color: blue"');
  });

  it("adds and removes elements while keeping the ids of the ones that stay", () => {
    const html = filled();
    const homeId = nodeFor(html, "home");
    const grown =
      '<nav class="nav" data-wirely-id="root"><a data-wirely-id="docs" href="/docs">Docs</a>' +
      '<a data-wirely-id="home" href="/">Home</a></nav>';
    const synced = syncComponents(html, [next(grown)]);
    expect(plain(synced)).toBe(page('<nav class="nav"><a href="/docs">Docs</a><a href="/">Home</a></nav>'));
    expect(nodeFor(synced, "home")).toBe(homeId);
  });

  it("unlinks a copy whose layout was edited and keeps its markup", () => {
    const html = filled();
    const edited = must(removeNode(html, nodeFor(html, "home")));
    const synced = syncComponents(edited, [component()]);
    expect(listCopies(synced)).toEqual([]);
    expect(plain(synced)).toBe(plain(edited));
    expect(plain(syncComponents(synced, [next(NAV.replace("Pricing", "Plans"))]))).toBe(plain(edited));
  });

  it("updates every copy on a page, a duplicated one included", () => {
    const html = filled();
    const twice = must(duplicateNode(html, nodeFor(html, "root"))).html;
    const synced = syncComponents(twice, [next(NAV.replace("Pricing", "Plans"))]);
    expect(synced.match(/>Plans</g)).toHaveLength(2);
    expect(listCopies(synced).map((copy) => copy.version)).toEqual([2, 2]);
    expect(stampNodeIds(synced)).toBe(synced);
  });

  it("leaves copies of a component it was not given, and text in comments and scripts", () => {
    const html = filled();
    expect(syncComponents(html, [])).toBe(html);
    expect(syncComponents(html, [{ ...next(NAV.replace("Home", "X")), id: ID.replace(/1$/, "2") }])).toBe(html);
    const quoted = page('<!-- <div data-wirely-component="Nav"></div> --><script>"<i data-wirely-component=Nav>"</script>');
    expect(syncComponents(quoted, [component()])).toBe(quoted);
  });

  it("keeps a copy's changes when its version is no longer in the history", () => {
    const html = filled();
    const renamed = must(setNodeText(html, nodeFor(html, "home"), "Overview"));
    const synced = syncComponents(renamed, [component(NAV.replace('class="nav"', 'class="bar"'), 40)]);
    expect(synced).toContain(">Overview<");
    expect(listCopies(synced)[0].version).toBe(40);
  });

  it("never drops what follows an unclosed placeholder", () => {
    const html = page('<div><div data-wirely-component="Nav"><p>MY CONTENT</p></div>');
    expect(syncComponents(html, [component()])).toBe(html);
  });

  it("keeps a changed label when the component puts an icon beside it, and later changes beside the icon", () => {
    const html = filled();
    const renamed = must(setNodeText(html, nodeFor(html, "home"), "Overview"));
    const withIcon = NAV.replace(">Home<", '><i data-wirely-id="icon" class="bi"></i> Home<');
    const synced = stampNodeIds(syncComponents(renamed, [next(withIcon)]));
    expect(plain(synced)).toContain('<a href="/"><i class="bi"></i> Overview</a>');

    const patched = synced.replace(" Overview<", " Start here<");
    const third = component(withIcon.replace("Pricing", "Plans"), 3, [{ version: 2, html: withIcon }]);
    expect(plain(syncComponents(patched, [third]))).toContain('<a href="/"><i class="bi"></i> Start here</a>');
  });

  it("moves a changed text with the words it replaced", () => {
    const html = filled();
    const renamed = must(setNodeText(html, nodeFor(html, "home"), "Overview"));
    const wrapped = NAV.replace(">Home<", '><svg data-wirely-id="i1"></svg><span data-wirely-id="s1">Home</span><');
    expect(plain(syncComponents(renamed, [next(wrapped)]))).toContain("<span>Overview</span>");

    const lines = '<p data-wirely-id="r">Hello<br>World</p>';
    const start = syncComponents(page('<p data-wirely-component="Nav"></p>'), [component(lines)]);
    const taller = component(lines.replace("Hello", "Big<br>Hello"), 2, [{ version: 1, html: lines }]);
    expect(plain(syncComponents(start.replace("Hello", "Hi"), [taller]))).toBe(page("<p>Big<br>Hi<br>World</p>"));
  });

  it("unlinks a copy rather than drop a text the component has no place for", () => {
    const html = filled();
    const renamed = must(setNodeText(html, nodeFor(html, "home"), "Overview"));
    const synced = syncComponents(renamed, [next(NAV.replace(">Home<", '><svg data-wirely-id="i1"></svg><'))]);
    expect(listCopies(synced)).toEqual([]);
    expect(synced).toContain(">Overview</a>");
  });

  it("keeps quotes in a merged class and style intact", () => {
    const quoted = `<p data-wirely-id="r" class='a before:content-["x"]' style="font-family: &#x27;Inter&#x27;; gap: 1px">A</p>`;
    const start = syncComponents(page('<p data-wirely-component="Nav"></p>'), [component(quoted)]);
    const edited = start.replace("class='a ", "class='a mine ").replace("gap: 1px", "gap: 2px");
    const changed = quoted.replace("class='a ", "class='b ").replace("Inter", "Geist");
    expect(plain(syncComponents(edited, [component(changed, 2, [{ version: 1, html: quoted }])]))).toBe(
      page(`<p class="b before:content-[&quot;x&quot;] mine" style="font-family: 'Geist'; gap: 2px">A</p>`),
    );
  });

  it("takes linear time on markup made to be slow", () => {
    const spaces = page(`<b data-wirely-component="z"${" ".repeat(400_000)}>x</b>`);
    const nested = page(`<b data-wirely-component="${ID}:1">`.repeat(5_000) + "</b>".repeat(5_000));
    const deep = page(`<b data-wirely-component="${ID}:1">${"<b>x</i>".repeat(50_000)}${"</b>".repeat(50_000)}</b>`);
    const started = performance.now();
    expect(listCopies(syncComponents(deep, [component()]))).toEqual([]);
    expect(syncComponents(spaces, [component()])).toBe(spaces);
    expect(listCopies(syncComponents(nested, [component()]))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it("leaves a placeholder in place rather than pass the size limit", () => {
    const html = page('<div data-wirely-component="Nav"></div>');
    expect(syncComponents(html, [component()], html.length + 10)).toBe(html);
  });
});

describe("prepareComponent", () => {
  const prepare = (html: string, previous?: string) => {
    const result = prepareComponent(html, previous);
    if (!result.ok) throw new Error(result.error);
    return result;
  };

  it("takes exactly one element", () => {
    for (const html of ["", "text", "<a>1</a><a>2</a>", "<img>", "<style>a{}</style>", "<nav>", page("<nav></nav>")]) {
      expect(prepareComponent(html).ok).toBe(false);
    }
    expect(prepareComponent("<nav><a>1</a></nav>").ok).toBe(true);
  });

  it("removes what a page may not hold", () => {
    const { html } = prepare('<nav onclick="steal()"><script src="https://evil.test/x.js"></script><a href="javascript:x">A</a></nav>');
    expect(plain(html)).toBe('<nav><a href="#">A</a></nav>');
  });

  it("keeps each element's key when an agent adds a link and drops the ids", () => {
    const { html, removedParts } = prepare(
      '<nav class="nav"><a href="/">Home</a><a href="/docs">Docs</a><a class="text-gray-500" href="/pricing">Pricing</a></nav>',
      NAV,
    );
    expect(html).toContain('<a data-wirely-id="home" href="/">Home');
    expect(html).toContain('data-wirely-id="price" class="text-gray-500" href="/pricing">Pricing');
    expect(removedParts).toBe(0);
  });

  it("follows a link that moved, and does not hand its key to a new one", () => {
    const link = (label: string) => `<a href="#">${label}</a>`;
    const first = prepare(`<nav>${["Home", "Pricing", "Blog"].map(link).join("")}</nav>`).html;
    const keyOf = (html: string, label: string) => new RegExp(`data-wirely-id="([^"]+)" href="#">${label}<`).exec(html)?.[1];
    const reordered = prepare(`<nav>${["Pricing", "Home", "Blog"].map(link).join("")}</nav>`, first).html;
    expect(["Home", "Pricing", "Blog"].map((label) => keyOf(reordered, label))).toEqual(
      ["Home", "Pricing", "Blog"].map((label) => keyOf(first, label)),
    );
    const swapped = prepare(`<nav>${["Pricing", "Blog", "Docs"].map(link).join("")}</nav>`, first);
    expect(keyOf(swapped.html, "Pricing")).toBe(keyOf(first, "Pricing"));
    expect(keyOf(swapped.html, "Docs")).not.toBe(keyOf(first, "Home"));
    expect(swapped.removedParts).toBe(1);
  });

  it("tells images apart by their source", () => {
    const image = (name: string) => `<img src="https://a.test/${name}.png">`;
    const first = prepare(`<div>${image("one")}${image("two")}</div>`).html;
    const keyOf = (html: string, name: string) => new RegExp(`data-wirely-id="([^"]+)" src="https://a.test/${name}.png`).exec(html)?.[1];
    const grown = prepare(`<div>${image("new")}${image("one")}${image("two")}</div>`, first).html;
    expect(keyOf(grown, "one")).toBe(keyOf(first, "one"));
    expect(keyOf(grown, "two")).toBe(keyOf(first, "two"));
  });

  it("accepts a component it saved near the size limit", () => {
    const big = prepare(`<nav>${'<a href="/x">Go</a>'.repeat(2_600)}</nav>`).html;
    expect(big.length).toBeGreaterThan(50_000);
    expect(prepare(big, big).html).toBe(big);
  });

  it("refuses a component inside a component", () => {
    expect(prepareComponent('<nav><div data-wirely-component="Logo"></div></nav>').ok).toBe(false);
  });

  it("matches by place when only text changed, and counts what went away", () => {
    const renamed = prepare('<nav class="nav"><a href="/x">Start</a><a href="/y">Plans</a></nav>', NAV);
    expect(renamed.html).toContain('<a data-wirely-id="price" href="/y">Plans');
    expect(prepare('<nav class="nav"><a href="/">Home</a></nav>', NAV).removedParts).toBe(1);
  });
});

describe("editing a copy", () => {
  it("finds the copy and part an element belongs to", () => {
    const html = filled();
    expect(findCopy(html, nodeFor(html, "price"))).toMatchObject({
      componentId: ID,
      rootId: nodeFor(html, "root"),
      partKey: "price",
    });
    expect(findCopy(html, /<main data-wirely-id="([^"]+)"/.exec(html)?.[1] ?? "")).toBeNull();
  });

  it("refuses a layout edit and allows text, deleting the copy, and unlinking it", () => {
    const html = filled();
    const root = nodeFor(html, "root");
    const known = new Set([ID]);
    expect(findBrokenCopy(html, must(removeNode(html, nodeFor(html, "home"))), known)).toBe(ID);
    expect(findBrokenCopy(html, must(removeNode(html, nodeFor(html, "home"))), new Set())).toBeNull();
    expect(findBrokenCopy(html, must(setNodeText(html, nodeFor(html, "home"), "A")), known)).toBeNull();
    expect(findBrokenCopy(html, must(removeNode(html, root)), known)).toBeNull();
    const detached = must(detachCopy(html, root));
    expect(findBrokenCopy(html, must(removeNode(detached, nodeFor(html, "home"))), known)).toBeNull();
  });

  it("pushes one element to the component without the page's active state", () => {
    const html = filled();
    const edited = must(setNodeText(html, nodeFor(html, "price"), "Plans"))
      .replace('class="text-gray-500"', 'class="bold" aria-current="page"')
      .replace(">Home<", ">Only here<");
    expect(pushPart(NAV, listCopies(edited)[0].html, "price")).toBe(
      NAV.replace('class="text-gray-500" href="/pricing">Pricing', 'class="bold" href="/pricing">Plans'),
    );
    expect(pushPart(NAV, listCopies(edited)[0].html, "gone")).toBeNull();
  });

  it("leaves the current page out of a component and on the element it was made from", () => {
    const element = NAV.replace('href="/pricing"', 'href="/pricing" aria-current="page"');
    const prepared = prepareComponent(element);
    if (!prepared.ok) throw new Error(prepared.error);
    expect(prepared.html).not.toContain("aria-current");
    expect(renderFirstCopy(component(prepared.html), element)).toContain(
      '<a data-wirely-id="price" data-wirely-part="price" class="text-gray-500" href="/pricing" aria-current="page">',
    );
  });
});

it("tells an agent which copies were not filled in or came unlinked", () => {
  const sent = page('<div data-wirely-component="Nav"></div><div data-wirely-component="Footer"></div>');
  const stored = syncComponents(sent, [component()]);
  expect(describeComponentWrite(sent, stored)).toStartWith('Not filled in: "Footer".');
  const html = filled();
  expect(describeComponentWrite(html, html)).toBe("");
  const edited = must(removeNode(html, nodeFor(html, "home")));
  expect(describeComponentWrite(edited, syncComponents(edited, [component()]))).toStartWith("1 component copy was unlinked");
});

it("keeps the newest versions within the size limit", () => {
  const big = "x".repeat(150_000);
  const history = [3, 2, 1].map((version) => ({ version, html: big }));
  expect(extendHistory(history, { version: 4, html: big }).map((entry) => entry.version)).toEqual([4, 3]);
});
