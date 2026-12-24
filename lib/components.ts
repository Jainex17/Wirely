/**
 * Linked components: a project's nav, card, or footer kept once and copied
 * into pages.
 *
 * A page stays one self-contained HTML string, so a copy is the component's
 * full markup, not a reference that every reader would have to resolve. Two
 * attributes link it. `data-wirely-component="<id>:<version>"` on the root says
 * what it was rendered from, and `data-wirely-part` on each element names the
 * component element it came from, which is that element's `data-wirely-id` in
 * the component.
 *
 * `syncComponents` runs on every page write. It renders placeholders and
 * brings copies of an older version up to date with a three way merge, so text
 * and attributes changed in one copy, like the active nav link, survive. A copy
 * whose layout was edited stops being a copy and keeps its markup, because
 * merging layout could drop the user's work without a word.
 */
import { sanitizeFragment } from "@/lib/iframeSecurity";
import {
  ATTRIBUTE_PATTERN,
  colorClassPattern,
  declarationName,
  escapeAttribute,
  findElementClose,
  findNodeSpan,
  forEachVisibleElement,
  hashString,
  isSelfClosing,
  NODE_ID_ATTRIBUTE,
  NODE_ID_FORMAT,
  OPAQUE_TAGS,
  readNodeId,
  removeNodeAttribute,
  scanTags,
  SKIPPED_TAGS,
  splitDeclarations,
  stampNodeIds,
  type Tag,
  unescapeAttribute,
} from "@/lib/pageNodes";

export const COMPONENT_ATTRIBUTE = "data-wirely-component";
export const PART_ATTRIBUTE = "data-wirely-part";

export const MAX_COMPONENTS_PER_PROJECT = 100;
export const MAX_COMPONENT_CHARS = 50_000;
const MAX_HISTORY_VERSIONS = 20;
const MAX_HISTORY_CHARS = 400_000;

/** Letters, digits, spaces, and _ . / - so a name is safe in an attribute and in a message. */
export const COMPONENT_NAME_FORMAT = /^[\p{L}\p{N}][\p{L}\p{N} _./-]{0,59}$/u;

export interface ComponentVersion {
  version: number;
  html: string;
}

/** What a copy is rendered from. `html` is one element whose node ids are the part keys. */
export interface ComponentSource {
  id: string;
  name: string;
  version: number;
  html: string;
  history: ComponentVersion[];
}

/** A component as the editor lists it. */
export interface ProjectComponent extends Omit<ComponentSource, "history"> {
  codePath: string | null;
}

const STAMP_PATTERN = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(\d{1,9})$/i;

const readStamp = (value: string) => {
  const match = STAMP_PATTERN.exec(value);
  return match ? { componentId: match[1].toLowerCase(), version: Number(match[2]) } : null;
};

/** Attribute names to raw source values, quotes included. A bare attribute is null. */
type Attributes = Map<string, string | null>;

const parseAttributes = (source: string): Attributes => {
  const attributes: Attributes = new Map();
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const name = match[1].toLowerCase();
    if (!attributes.has(name)) attributes.set(name, match[2] ?? null);
  }
  return attributes;
};

const unquote = (raw: string | null | undefined) => (raw ?? "").replace(/^(["'])([\s\S]*)\1$/, "$2");

const readAttribute = (tag: Tag, name: string) => {
  const attributes = parseAttributes(tag.attributes);
  return attributes.has(name) ? unescapeAttribute(unquote(attributes.get(name))) : null;
};

const LINK_ATTRIBUTES = [NODE_ID_ATTRIBUTE, PART_ATTRIBUTE, COMPONENT_ATTRIBUTE];

interface Part {
  tag: string;
  nodeId: string | null;
  partKey: string | null;
  /** Every attribute but the three that link a copy. */
  attributes: Attributes;
  start: number;
  openEnd: number;
  isSelfClosed: boolean;
  /** The content of an element with no child tags, or null. */
  text: string | null;
}

/** The elements of a fragment in document order. An <svg> is one part. */
const parseParts = (html: string): Part[] => {
  const parts: Part[] = [];
  forEachVisibleElement(html, (tag) => {
    const attributes = parseAttributes(tag.attributes);
    const partKey = unquote(attributes.get(PART_ATTRIBUTE)) || null;
    for (const name of LINK_ATTRIBUTES) attributes.delete(name);
    const next = html.indexOf("<", tag.end);
    const isTextOnly =
      !isSelfClosing(tag) &&
      !OPAQUE_TAGS.has(tag.name) &&
      next !== -1 &&
      html.slice(next, next + 2 + tag.name.length).toLowerCase() === `</${tag.name}`;
    parts.push({
      tag: tag.name,
      nodeId: readNodeId(tag.attributes),
      partKey,
      attributes,
      start: tag.start,
      openEnd: tag.end,
      isSelfClosed: tag.attributes.trimEnd().endsWith("/"),
      text: isTextOnly ? html.slice(tag.end, next) : null,
    });
  });
  return parts;
};

/** The fragment with each part's opening tag and text replaced by what `render` returns. */
const renderParts = (html: string, parts: Part[], render: (part: Part, index: number) => string) => {
  const pieces: string[] = [];
  let last = 0;
  parts.forEach((part, index) => {
    pieces.push(html.slice(last, part.start), render(part, index));
    last = part.openEnd + (part.text?.length ?? 0);
  });
  pieces.push(html.slice(last));
  return pieces.join("");
};

const openTag = (part: Part, links: Array<[string, string | null]>, attributes: Attributes) => {
  const linked = links.flatMap(([name, value]) => (value === null ? [] : [` ${name}="${value}"`]));
  const own = [...attributes].map(([name, raw]) => (raw === null ? ` ${name}` : ` ${name}=${raw}`));
  return `<${part.tag}${linked.join("")}${own.join("")}${part.isSelfClosed ? " /" : ""}>`;
};

/**
 * The fragment's layout: which part sits where, and everything between them,
 * without attributes or text. Two fragments with the same layout differ only
 * in what a copy may change.
 */
const layoutOf = (html: string, key: (part: Part) => string | null) =>
  renderParts(html, parseParts(html), (part) => `<${part.tag}#${key(part) ?? ""}>${part.text === null ? "" : "#text"}`).replace(
    /\s+/g,
    " ",
  );

const componentLayout = (html: string) => layoutOf(html, (part) => part.nodeId);
const copyLayout = (html: string) => layoutOf(html, (part) => part.partKey);

const classTokens = (raw: string | null | undefined) => unquote(raw).split(/\s+/).filter(Boolean);

/** The component's classes, less those the copy dropped, plus those it added. */
const mergeClasses = (base: string[], own: string[], next: string[]) => {
  const added = own.filter((name) => !base.includes(name));
  const dropped = new Set(base.filter((name) => !own.includes(name)));
  // A color set on the copy replaces the component's color class, whatever it
  // is by now. Two color classes at once would let CSS order pick one.
  const recolored = (["text", "bg"] as const)
    .map(colorClassPattern)
    .filter((pattern) => added.some((name) => pattern.test(name)));
  const kept = next.filter((name) => !dropped.has(name) && !recolored.some((pattern) => pattern.test(name)));
  return [...new Set([...kept, ...added])].join(" ");
};

const styleValues = (raw: string | null | undefined) =>
  new Map(
    splitDeclarations(unescapeAttribute(unquote(raw))).map((declaration) => [
      declarationName(declaration),
      declaration,
    ]),
  );

/** `mergeClasses` for a style attribute, one declaration at a time. */
const mergeStyles = (base: Map<string, string>, own: Map<string, string>, next: Map<string, string>) => {
  const merged = new Map(next);
  for (const name of new Set([...base.keys(), ...own.keys()])) {
    const value = own.get(name);
    if (value === base.get(name)) continue;
    if (value === undefined) merged.delete(name);
    else merged.set(name, value);
  }
  return [...merged.values()].join("; ");
};

const quote = (value: string) => `"${escapeAttribute(value)}"`;

/** One part's attributes: the copy's where it differs from what it was rendered from, else the component's. */
const mergeAttributes = (base: Attributes, own: Attributes, next: Attributes) => {
  const merged: Attributes = new Map();
  const same = (a: Attributes, b: Attributes, name: string) =>
    a.has(name) === b.has(name) && unquote(a.get(name)) === unquote(b.get(name));
  for (const name of new Set([...next.keys(), ...own.keys()])) {
    if (same(own, base, name)) {
      if (next.has(name)) merged.set(name, next.get(name) ?? null);
    } else if (own.has(name) && next.has(name) && !same(base, next, name) && name === "class") {
      const classes = [base, own, next].map((side) => classTokens(side.get(name)));
      merged.set(name, `"${mergeClasses(classes[0], classes[1], classes[2])}"`);
    } else if (own.has(name) && next.has(name) && !same(base, next, name) && name === "style") {
      const styles = [base, own, next].map((side) => styleValues(side.get(name)));
      merged.set(name, quote(mergeStyles(styles[0], styles[1], styles[2])));
    } else if (own.has(name)) {
      merged.set(name, own.get(name) ?? null);
    }
  }
  return merged;
};

const byKey = (parts: Part[], key: (part: Part) => string | null) =>
  new Map(parts.flatMap((part) => (key(part) ? [[key(part), part] as const] : [])));

/**
 * The component as a copy to put in a page. With `rootId` the copy's elements
 * get ids derived from it, so the same copy rendered into a page and into the
 * agent's baseline of that page gets the same ids. With `keepIds` they keep the
 * component's, for the element the component was just made from.
 */
export const renderCopy = (
  component: Omit<ComponentSource, "history" | "name">,
  { rootId = null, keepIds = false, merge }: {
    rootId?: string | null;
    keepIds?: boolean;
    /** The copy being updated and the component HTML it was rendered from. */
    merge?: { copy: string; base: string };
  } = {},
) => {
  const ownParts = merge ? byKey(parseParts(merge.copy), (part) => part.partKey) : null;
  const baseParts = merge ? byKey(parseParts(merge.base), (part) => part.nodeId) : null;

  return renderParts(component.html, parseParts(component.html), (part, index) => {
    const key = part.nodeId;
    const own = ownParts?.get(key);
    const base = baseParts?.get(key);
    const derivedId = keepIds
      ? key
      : index === 0
        ? rootId
        : rootId && hashString(`${rootId}:${key}`).toString(36);
    const text = own && base && part.text !== null && own.text !== null && own.text !== base.text ? own.text : part.text;
    return (
      openTag(
        part,
        [
          [NODE_ID_ATTRIBUTE, own?.nodeId ?? derivedId],
          [COMPONENT_ATTRIBUTE, index === 0 ? `${component.id}:${component.version}` : null],
          [PART_ATTRIBUTE, key],
        ],
        own && base ? mergeAttributes(base.attributes, own.attributes, part.attributes) : part.attributes,
      ) + (text ?? "")
    );
  });
};

const elementEnd = (html: string, tag: Tag) => {
  const tags = scanTags(html.slice(tag.start));
  const first = tags.next().value;
  const close = first ? findElementClose(first, tags) : null;
  return close ? tag.start + close.end : null;
};

/**
 * Renders every placeholder and out of date copy in a page. A placeholder is
 * any element whose `data-wirely-component` is a component's name. Its content
 * is ignored. Running it again on its own output changes nothing.
 *
 * A copy of a component that is not in `components` is left alone, so a failed
 * read cannot unlink a project's copies, and one that would push the page past
 * `maxChars` stays as it is.
 */
export const syncComponents = (html: string, components: ComponentSource[], maxChars = Infinity) => {
  if (components.length === 0 || !html.includes(COMPONENT_ATTRIBUTE)) return html;
  const byId = new Map(components.map((component) => [component.id.toLowerCase(), component]));
  const byName = new Map(components.map((component) => [component.name.toLowerCase(), component]));

  const pieces: string[] = [];
  let last = 0;
  let length = html.length;
  const replace = (start: number, end: number, next: string) => {
    const nextLength = length + next.length - (end - start);
    if (next.length > end - start && nextLength > maxChars) return;
    pieces.push(html.slice(last, start), next);
    last = end;
    length = nextLength;
  };

  let skipUntil = 0;
  for (const tag of scanTags(html)) {
    if (tag.isClosing || tag.start < skipUntil || !tag.attributes.includes(COMPONENT_ATTRIBUTE)) continue;
    const value = readAttribute(tag, COMPONENT_ATTRIBUTE);
    if (value === null || SKIPPED_TAGS.has(tag.name)) continue;
    const end = elementEnd(html, tag);
    if (end === null) continue;
    const rootId = readNodeId(tag.attributes);

    const stamp = readStamp(value);
    if (!stamp) {
      const component = byName.get(value.trim().toLowerCase());
      if (!component) continue;
      skipUntil = end;
      replace(tag.start, end, renderCopy(component, { rootId }));
      continue;
    }

    const component = byId.get(stamp.componentId);
    if (!component) continue;
    const copy = html.slice(tag.start, end);
    const isCurrent = stamp.version >= component.version;
    // A version too old to be kept merges against the current one, which reads
    // every difference as the copy's own. Reset clears those.
    const base = isCurrent
      ? component.html
      : (component.history.find((entry) => entry.version === stamp.version)?.html ?? component.html);
    if (copyLayout(copy) !== componentLayout(base)) {
      const attribute = tag.attributes.match(new RegExp(`\\s${COMPONENT_ATTRIBUTE}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, "i"));
      if (!attribute) continue;
      const start = tag.start + 1 + tag.name.length + (attribute.index ?? 0);
      replace(start, start + attribute[0].length, "");
      continue;
    }
    skipUntil = end;
    if (!isCurrent) replace(tag.start, end, renderCopy(component, { rootId, merge: { copy, base } }));
  }
  pieces.push(html.slice(last));
  return pieces.join("");
};

export interface PageCopy {
  componentId: string;
  version: number;
  rootId: string | null;
  html: string;
}

/** Every linked copy in a page, in document order. */
export const listCopies = (html: string): PageCopy[] => {
  if (!html.includes(COMPONENT_ATTRIBUTE)) return [];
  const copies: PageCopy[] = [];
  for (const tag of scanTags(html)) {
    if (tag.isClosing || !tag.attributes.includes(COMPONENT_ATTRIBUTE)) continue;
    const stamp = readStamp(readAttribute(tag, COMPONENT_ATTRIBUTE) ?? "");
    const end = stamp && elementEnd(html, tag);
    if (stamp && end) copies.push({ ...stamp, rootId: readNodeId(tag.attributes), html: html.slice(tag.start, end) });
  }
  return copies;
};

/** The copy that holds an element, and which part of it the element is. */
export const findCopy = (html: string, nodeId: string) => {
  const copy = listCopies(html).findLast((candidate) => findNodeSpan(candidate.html, nodeId) !== null);
  if (!copy) return null;
  const part = parseParts(copy.html).find((candidate) => candidate.nodeId === nodeId);
  return { ...copy, partKey: part?.partKey ?? null };
};

/** The names of a page's placeholders still to render, repeats included. */
const listPlaceholders = (html: string) =>
  html.includes(COMPONENT_ATTRIBUTE)
    ? [...scanTags(html)].flatMap((tag) => {
        if (tag.isClosing || !tag.attributes.includes(COMPONENT_ATTRIBUTE)) return [];
        const value = readAttribute(tag, COMPONENT_ATTRIBUTE)?.trim();
        return value && !readStamp(value) ? [value] : [];
      })
    : [];

/** Component names and ids a page's HTML mentions, for loading only those. */
export const readComponentReferences = (html: string) => ({
  ids: [...new Set(listCopies(html).map((copy) => copy.componentId))],
  names: [...new Set(listPlaceholders(html))],
});

/**
 * The id of a copy whose layout an edit changed while it stayed linked, or
 * null. The editor refuses such an edit, since saving it would unlink the copy.
 */
export const findBrokenCopy = (before: string, after: string, componentIds: ReadonlySet<string>) => {
  const layouts = new Map(listCopies(after).map((copy) => [copy.rootId, copyLayout(copy.html)]));
  const broken = listCopies(before).find((copy) => {
    if (!copy.rootId || !componentIds.has(copy.componentId)) return false;
    const layout = layouts.get(copy.rootId);
    return layout !== undefined && layout !== copyLayout(copy.html);
  });
  return broken?.componentId ?? null;
};

/** The page with one copy unlinked. It keeps its markup and stops following the component. */
export const detachCopy = (html: string, rootId: string) =>
  removeNodeAttribute(html, rootId, COMPONENT_ATTRIBUTE);

/** The page with the element replaced by `markup`, or null when it is gone. */
export const replaceNode = (html: string, nodeId: string, markup: string) => {
  const span = findNodeSpan(html, nodeId);
  return span ? html.slice(0, span.start) + markup + html.slice(span.end) : null;
};

// Which copy is current is about the page the copy is on, never the component.
const COPY_ONLY_ATTRIBUTES = new Set(["aria-current"]);

/** The component with one element's text and attributes taken from a copy. Null when either lacks the element. */
export const pushPart = (component: string, copy: string, partKey: string) => {
  const own = parseParts(copy).find((part) => part.partKey === partKey);
  const parts = parseParts(component);
  if (!own || !parts.some((part) => part.nodeId === partKey)) return null;
  return renderParts(component, parts, (part) => {
    if (part.nodeId !== partKey) return component.slice(part.start, part.openEnd) + (part.text ?? "");
    const attributes = new Map([...own.attributes].filter(([name]) => !COPY_ONLY_ATTRIBUTES.has(name)));
    return (
      openTag(part, [[NODE_ID_ATTRIBUTE, partKey]], attributes) +
      (part.text !== null && own.text !== null ? own.text : (part.text ?? ""))
    );
  });
};

/** Pairs of indexes in a longest common subsequence of `a` and `b`. */
const commonSubsequence = (a: string[], b: string[]) => {
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
};

/**
 * A key per part of `next`. An agent that rewrites a component often drops its
 * ids, and new keys would lose what every copy changed, so parts without one
 * take the key of the part they line up with in `previous`: by place when the
 * tags are the same, else by tag, text, and link.
 */
const carryKeys = (next: Part[], previous: Part[]) => {
  const seen = new Set<string>();
  const keys = next.map((part) => {
    const key = part.partKey ?? part.nodeId;
    if (!key || !NODE_ID_FORMAT.test(key) || seen.has(key)) return null;
    seen.add(key);
    return key;
  });
  const freeNext = next.flatMap((part, index) => (keys[index] ? [] : [{ part, index }]));
  const freePrevious = previous.filter((part) => part.nodeId && !seen.has(part.nodeId));
  const signature = (part: Part) => [part.tag, part.text?.trim() ?? "", unquote(part.attributes.get("href"))].join("|");
  const sameTags =
    freeNext.length === freePrevious.length && freeNext.every(({ part }, index) => part.tag === freePrevious[index].tag);
  const pairs = sameTags
    ? freeNext.map((_, index): [number, number] => [index, index])
    : commonSubsequence(
        freeNext.map(({ part }) => signature(part)),
        freePrevious.map(signature),
      );
  for (const [nextIndex, previousIndex] of pairs) {
    keys[freeNext[nextIndex].index] = freePrevious[previousIndex].nodeId;
  }
  return keys;
};

export type PrepareComponentResult =
  | { ok: true; html: string; removedParts: number }
  | { ok: false; error: string };

/**
 * Cleans HTML into a component: sanitized, one root element, every element
 * keyed, no links to other components. `previous` is the version it replaces.
 */
export const prepareComponent = (html: string, previous?: string): PrepareComponentResult => {
  const source = sanitizeFragment(html).trim();
  if (source.length > MAX_COMPONENT_CHARS) {
    return { ok: false, error: `A component can be at most ${MAX_COMPONENT_CHARS} characters.` };
  }
  if (/<(?:!doctype|html|head|body)\b/i.test(source)) {
    return { ok: false, error: "Send the component's one element, not a whole page." };
  }
  const root = scanTags(source).next().value;
  if (!root || root.start !== 0 || root.isClosing || SKIPPED_TAGS.has(root.name) || isSelfClosing(root)) {
    return { ok: false, error: "A component must be one element, such as <nav>...</nav>, with any <style> inside it." };
  }
  if (elementEnd(source, root) !== source.length) {
    return { ok: false, error: "A component must be one closed element. Wrap the content in a single <div>." };
  }

  const parts = parseParts(source);
  const previousParts = previous ? parseParts(previous) : [];
  const keys = carryKeys(parts, previousParts);
  // The root is the root in every version, whatever its tag or key.
  const rootKey = previousParts[0]?.nodeId;
  if (rootKey && keys[0] !== rootKey) {
    const taken = keys.indexOf(rootKey);
    if (taken !== -1) keys[taken] = null;
    keys[0] = rootKey;
  }
  const prepared = stampNodeIds(
    renderParts(source, parts, (part, index) => openTag(part, [[NODE_ID_ATTRIBUTE, keys[index]]], part.attributes) + (part.text ?? "")),
  );
  const kept = new Set(parseParts(prepared).map((part) => part.nodeId));
  return {
    ok: true,
    html: prepared,
    removedParts: previousParts.filter((part) => !kept.has(part.nodeId)).length,
  };
};

/** Past versions to keep once `replaced` is no longer current, newest first. */
export const extendHistory = (history: ComponentVersion[], replaced: ComponentVersion) => {
  let chars = 0;
  return [replaced, ...history].slice(0, MAX_HISTORY_VERSIONS).filter((entry, index) => {
    chars += entry.html.length;
    return index === 0 || chars <= MAX_HISTORY_CHARS;
  });
};

/** What an agent needs to hear about components after a page write. Empty when nothing stands out. */
export const describeComponentWrite = (sentHtml: string, storedHtml: string) => {
  const lines: string[] = [];
  const unfilled = listPlaceholders(storedHtml);
  if (unfilled.length > 0) {
    lines.push(
      `Not filled in: ${[...new Set(unfilled)].map((name) => `"${name}"`).join(", ")}. No component has that name, ` +
        "or the page would be too large. Call list_components for the names.",
    );
  }
  const filled = listPlaceholders(sentHtml).length - unfilled.length;
  const unlinked = listCopies(sentHtml).length + filled - listCopies(storedHtml).length;
  if (unlinked > 0) {
    lines.push(
      `${unlinked} component ${unlinked === 1 ? "copy was" : "copies were"} unlinked, because the edit added, ` +
        "removed, or moved something inside. The markup is kept but no longer follows the component. To change " +
        "the layout of every copy, use set_component.",
    );
  }
  return lines.join("\n");
};
