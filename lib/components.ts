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
  ARTBOARD_MARKER,
  colorClassPattern,
  declarationName,
  escapeAttribute,
  findNodeSpan,
  hashString,
  INLINE_COLOR_ATTRIBUTES,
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

const NAME_PATTERN = /[^\s"'>/=]+/y;
const VALUE_PATTERN = /\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+)/y;

/**
 * Reads attributes one at a time, each from where the last ended. A pattern
 * searched over the whole tag takes quadratic time on a long run of spaces,
 * which a page can hold.
 */
const parseAttributes = (source: string) => {
  const attributes: Attributes = new Map();
  const spans = new Map<string, { start: number; end: number }>();
  let at = 0;
  while (at < source.length) {
    NAME_PATTERN.lastIndex = at;
    const name = NAME_PATTERN.exec(source)?.[0].toLowerCase();
    if (!name) {
      at += 1;
      continue;
    }
    const start = at;
    at += name.length;
    VALUE_PATTERN.lastIndex = at;
    const value = VALUE_PATTERN.exec(source);
    if (value) at += value[0].length;
    if (attributes.has(name)) continue;
    attributes.set(name, value?.[1] ?? null);
    spans.set(name, { start, end: at });
  }
  return { attributes, spans };
};

const unquote = (raw: string | null | undefined) => (raw ?? "").replace(/^(["'])([\s\S]*)\1$/, "$2");

const quote = (value: string) => `"${escapeAttribute(value)}"`;

// About one copy, never the component: which link is the current page, and what
// color the inspector's Reset goes back to.
const COPY_ONLY_ATTRIBUTES = new Set<string>(["aria-current", ...Object.values(INLINE_COLOR_ATTRIBUTES)]);

const LINK_ATTRIBUTES = [NODE_ID_ATTRIBUTE, PART_ATTRIBUTE, COMPONENT_ATTRIBUTE];

interface Part {
  tag: string;
  parent: Part | null;
  nodeId: string | null;
  partKey: string | null;
  /** Every attribute but the three that link a copy. */
  attributes: Attributes;
  start: number;
  end: number;
  isSelfClosed: boolean;
  /** The text runs directly inside it, trimmed. */
  texts: string[];
  /** The start of all the text inside it, its children's included. */
  label: string;
}

/** A stretch of source a copy can change: an opening tag, or a run of text and which one of its element's it is. */
type Field =
  | { kind: "tag"; part: Part; start: number; end: number }
  | { kind: "text"; part: Part; index: number; start: number; end: number };

const LABEL_CHARS = 120;

/**
 * A fragment's elements and text in document order. Everything between the
 * fields (closing tags, <style>, comments, the inside of an <svg>) is layout.
 * An element with no child tags always has one text run, even when it is empty.
 */
const parseFields = (html: string): Field[] => {
  const fields: Field[] = [];
  const open: Array<{ name: string; part: Part | null; openEnd: number }> = [];
  // How many of each tag are open, so a stray closing tag is not searched for.
  const openCounts = new Map<string, number>();
  let opaque: { name: string; depth: number } | null = null;
  let cursor = 0;
  for (const tag of scanTags(html)) {
    if (opaque) {
      if (tag.name === opaque.name && (tag.isClosing || !isSelfClosing(tag))) opaque.depth += tag.isClosing ? -1 : 1;
      if (opaque.depth === 0) opaque = null;
      cursor = tag.end;
      continue;
    }

    const parent = open.at(-1);
    const text = html.slice(cursor, tag.start);
    const isWhole = tag.isClosing && parent?.name === tag.name && parent.openEnd === cursor;
    if (parent?.part && !text.includes("<") && (isWhole || text.trim())) {
      const start = isWhole ? cursor : cursor + text.length - text.trimStart().length;
      const end = isWhole ? tag.start : cursor + text.trimEnd().length;
      fields.push({ kind: "text", part: parent.part, index: parent.part.texts.length, start, end });
      parent.part.texts.push(text.trim());
      // From the inside out. Once one label is full, so are those around it.
      for (let index = open.length - 1; index >= 0; index -= 1) {
        const { part } = open[index];
        if (!part) continue;
        if (part.label.length >= LABEL_CHARS) break;
        part.label += `${text.trim().slice(0, LABEL_CHARS)} `;
      }
    }
    cursor = tag.end;

    if (tag.isClosing) {
      let isOpen = (openCounts.get(tag.name) ?? 0) > 0;
      while (isOpen) {
        const closed = open.pop();
        if (!closed) break;
        openCounts.set(closed.name, (openCounts.get(closed.name) ?? 1) - 1);
        isOpen = closed.name !== tag.name;
      }
      continue;
    }
    let part: Part | null = null;
    if (!SKIPPED_TAGS.has(tag.name)) {
      const { attributes } = parseAttributes(tag.attributes);
      const partKey = unquote(attributes.get(PART_ATTRIBUTE)) || null;
      for (const name of LINK_ATTRIBUTES) attributes.delete(name);
      part = {
        tag: tag.name,
        parent: open.findLast((entry) => entry.part)?.part ?? null,
        nodeId: readNodeId(tag.attributes),
        partKey,
        attributes,
        start: tag.start,
        end: tag.end,
        isSelfClosed: tag.attributes.trimEnd().endsWith("/"),
        texts: [],
        label: "",
      };
      fields.push({ kind: "tag", part, start: tag.start, end: tag.end });
    }
    if (isSelfClosing(tag)) continue;
    if (part && OPAQUE_TAGS.has(tag.name) && !ARTBOARD_MARKER.test(tag.attributes)) {
      opaque = { name: tag.name, depth: 1 };
    } else {
      open.push({ name: tag.name, part, openEnd: tag.end });
      openCounts.set(tag.name, (openCounts.get(tag.name) ?? 0) + 1);
    }
  }
  return fields;
};

const partsOf = (fields: Field[]) => fields.flatMap((field) => (field.kind === "tag" ? [field.part] : []));

/** The fragment with each field replaced by what `render` returns. */
const renderFields = (html: string, fields: Field[], render: (field: Field) => string) => {
  const pieces: string[] = [];
  let last = 0;
  for (const field of fields) {
    pieces.push(html.slice(last, field.start), render(field));
    last = field.end;
  }
  pieces.push(html.slice(last));
  return pieces.join("");
};

const openTag = (part: Part, links: Array<[string, string | null]>, attributes: Attributes) => {
  const linked = links.flatMap(([name, value]) => (value === null ? [] : [` ${name}="${value}"`]));
  const own = [...attributes].map(([name, raw]) => (raw === null ? ` ${name}` : ` ${name}=${raw}`));
  return `<${part.tag}${linked.join("")}${own.join("")}${part.isSelfClosed ? " /" : ""}>`;
};

/**
 * The fragment's layout: which part and which text sit where, and everything
 * between them, without attributes, words, or spacing. Two fragments with the
 * same layout differ only in what a copy may change.
 */
const layoutOf = (html: string, key: (part: Part) => string | null) =>
  renderFields(html, parseFields(html), (field) =>
    field.kind === "tag" ? `<${field.part.tag}#${key(field.part) ?? ""}>` : "#text",
  ).replace(/\s+/g, "");

const componentLayout = (html: string) => layoutOf(html, (part) => part.nodeId);
const copyLayout = (html: string) => layoutOf(html, (part) => part.partKey);

const classTokens = (raw: string | null | undefined) => unescapeAttribute(unquote(raw)).split(/\s+/).filter(Boolean);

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
      merged.set(name, quote(mergeClasses(classes[0], classes[1], classes[2])));
    } else if (own.has(name) && next.has(name) && !same(base, next, name) && name === "style") {
      const styles = [base, own, next].map((side) => styleValues(side.get(name)));
      merged.set(name, quote(mergeStyles(styles[0], styles[1], styles[2])));
    } else if (own.has(name)) {
      merged.set(name, own.get(name) ?? null);
    }
  }
  return merged;
};

type TextField = Extract<Field, { kind: "text" }>;

/**
 * Where each text a copy changed goes in the new component: to the run that
 * still says what the copy's said before, anywhere inside the same element, so
 * a label survives an icon or a <span> put around it. Else to the same run of
 * the element, when it still has as many. Null when one has nowhere to go.
 */
const placeTexts = (fields: Field[], own: Map<string | null, Part>, base: Map<string | null, Part>) => {
  const runsByText = new Map<string, TextField[]>();
  const runsByKey = new Map<string | null, TextField[]>();
  for (const field of fields) {
    if (field.kind !== "text") continue;
    const text = field.part.texts[field.index];
    runsByText.set(text, [...(runsByText.get(text) ?? []), field]);
    runsByKey.set(field.part.nodeId, [...(runsByKey.get(field.part.nodeId) ?? []), field]);
  }
  const isInside = (part: Part | null, key: string | null) => {
    for (let at = part; at; at = at.parent) if (at.nodeId === key) return true;
    return false;
  };
  const kept = new Set(partsOf(fields).map((part) => part.nodeId));
  const placed = new Map<Field, string>();
  for (const [key, part] of own) {
    const before = base.get(key)?.texts;
    // An element the component dropped takes its text along, which the save reports.
    if (!before || !kept.has(key)) continue;
    for (const [index, text] of part.texts.entries()) {
      if (text === before[index]) continue;
      const runs = runsByKey.get(key) ?? [];
      const run =
        runsByText.get(before[index])?.find((field) => !placed.has(field) && isInside(field.part, key)) ??
        (runs.length === before.length && !placed.has(runs[index]) ? runs[index] : undefined);
      if (!run) return null;
      placed.set(run, text);
    }
  }
  return placed;
};

const byKey = (parts: Part[], key: (part: Part) => string | null) =>
  new Map(parts.flatMap((part) => (key(part) ? [[key(part), part] as const] : [])));

/**
 * The component as a copy to put in a page. With `rootId` the copy's elements
 * get ids derived from it, so the same copy rendered into a page and into the
 * agent's baseline of that page gets the same ids. With `keepIds` they keep the
 * component's, for the element the component was just made from. Null when a
 * text the copy changed has no place in the component any more.
 */
const renderMerged = (
  component: Omit<ComponentSource, "history" | "name">,
  { rootId = null, keepIds = false, merge }: {
    rootId?: string | null;
    keepIds?: boolean;
    /**
     * The markup being replaced and the component HTML it was rendered from,
     * for what to keep. It is a copy, or the element the component was made from.
     */
    merge?: { copy: string; base: string };
  } = {},
) => {
  const own = merge && byKey(partsOf(parseFields(merge.copy)), (part) => part.partKey ?? part.nodeId);
  const base = merge && byKey(partsOf(parseFields(merge.base)), (part) => part.nodeId);
  const fields = parseFields(component.html);
  const placed = own && base ? placeTexts(fields, own, base) : new Map<Field, string>();
  if (!placed) return null;

  return renderFields(component.html, fields, (field) => {
    const { part } = field;
    const key = part.nodeId;
    const ownPart = own?.get(key);
    const basePart = base?.get(key);
    if (field.kind === "text") return placed.get(field) ?? component.html.slice(field.start, field.end);
    const isRoot = field.start === 0;
    const derivedId = keepIds ? key : isRoot ? rootId : rootId && hashString(`${rootId}:${key}`).toString(36);
    return openTag(
      part,
      [
        [NODE_ID_ATTRIBUTE, ownPart?.nodeId ?? derivedId],
        [COMPONENT_ATTRIBUTE, isRoot ? `${component.id}:${component.version}` : null],
        [PART_ATTRIBUTE, key],
      ],
      ownPart && basePart ? mergeAttributes(basePart.attributes, ownPart.attributes, part.attributes) : part.attributes,
    );
  });
};

/** A fresh copy of the component. See `renderMerged` for the ids. */
export const renderCopy = (component: Omit<ComponentSource, "history" | "name">, rootId: string | null = null) =>
  // Only a merge can fail to render.
  renderMerged(component, { rootId }) ?? component.html;

/** The element a component was just made from, as its first copy: same ids, and still marked as current. */
export const renderFirstCopy = (component: Omit<ComponentSource, "history" | "name">, element: string) =>
  renderMerged(component, { keepIds: true, merge: { copy: dropPartKeys(element), base: component.html } }) ??
  renderCopy(component);

/** An element's markup without part keys a detached copy left in it, so its own ids name its elements. */
export const dropPartKeys = (html: string) =>
  html.replace(new RegExp(`\\s${PART_ATTRIBUTE}="[^"]*"`, "g"), "");

interface LinkedElement {
  tag: Tag;
  value: string;
  start: number;
  end: number;
  /** Where its content ends and its closing tag starts. */
  closeStart: number;
}

/** Every closed element with a component attribute, in document order. One pass, however they nest. */
const findLinkedElements = (html: string): LinkedElement[] => {
  if (!html.includes(COMPONENT_ATTRIBUTE)) return [];
  const found: LinkedElement[] = [];
  // An element ends at the closing tag that balances its own tag name.
  const openByName = new Map<string, Array<LinkedElement | null>>();
  for (const tag of scanTags(html)) {
    const open = openByName.get(tag.name) ?? [];
    openByName.set(tag.name, open);
    if (tag.isClosing) {
      const element = open.pop();
      if (element) Object.assign(element, { closeStart: tag.start, end: tag.end });
      continue;
    }
    const raw =
      SKIPPED_TAGS.has(tag.name) || !tag.attributes.includes(COMPONENT_ATTRIBUTE)
        ? undefined
        : parseAttributes(tag.attributes).attributes.get(COMPONENT_ATTRIBUTE);
    const element =
      raw === undefined
        ? null
        : { tag, value: unescapeAttribute(unquote(raw)).trim(), start: tag.start, end: 0, closeStart: 0 };
    if (element) found.push(element);
    if (isSelfClosing(tag)) {
      if (element) Object.assign(element, { closeStart: tag.end, end: tag.end });
    } else {
      open.push(element);
    }
  }
  return found.filter((element) => element.end > 0);
};

/**
 * Renders every placeholder and out of date copy in a page. A placeholder is
 * an empty element whose `data-wirely-component` is a component's name. One with
 * content is left alone, since an unclosed tag would take in the page after it.
 * Running this again on its own output changes nothing.
 *
 * A copy of a component that is not in `components` is left alone, so a failed
 * read cannot unlink a project's copies, and one that would push the page past
 * `maxChars` stays as it is. A copy that cannot be brought up to date without
 * losing something changed in it is unlinked.
 */
export const syncComponents = (html: string, components: ComponentSource[], maxChars = Infinity) => {
  if (components.length === 0) return html;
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
  const elements = findLinkedElements(html);
  for (const [index, { tag, value, start, end, closeStart }] of elements.entries()) {
    if (start < skipUntil) continue;
    const rootId = readNodeId(tag.attributes);

    const stamp = readStamp(value);
    if (!stamp) {
      const component = byName.get(value.toLowerCase());
      if (!component || html.slice(tag.end, closeStart).trim()) continue;
      skipUntil = end;
      replace(start, end, renderCopy(component, rootId));
      continue;
    }

    const component = byId.get(stamp.componentId);
    if (!component) continue;
    const copy = html.slice(start, end);
    const isCurrent = stamp.version >= component.version;
    // A version too old to be kept merges against the current one, which reads
    // every difference as the copy's own. Reset clears those.
    const base = isCurrent
      ? component.html
      : (component.history.find((entry) => entry.version === stamp.version)?.html ?? component.html);
    // Components are never nested, so a copy that holds another was edited.
    const holdsAnother = (elements[index + 1]?.start ?? Infinity) < end;
    const isEdited = holdsAnother || copyLayout(copy) !== componentLayout(base);
    const updated = isEdited || isCurrent ? null : renderMerged(component, { rootId, merge: { copy, base } });
    if (isEdited || (!isCurrent && updated === null)) {
      const attribute = parseAttributes(tag.attributes).spans.get(COMPONENT_ATTRIBUTE);
      const offset = start + 1 + tag.name.length;
      // With the space before it.
      if (attribute) replace(offset + attribute.start - 1, offset + attribute.end, "");
      continue;
    }
    skipUntil = end;
    if (updated !== null) replace(start, end, updated);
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
export const listCopies = (html: string): PageCopy[] =>
  findLinkedElements(html).flatMap(({ tag, value, start, end }) => {
    const stamp = readStamp(value);
    return stamp ? [{ ...stamp, rootId: readNodeId(tag.attributes), html: html.slice(start, end) }] : [];
  });

/** The copy that holds an element, and which part of it the element is. */
export const findCopy = (html: string, nodeId: string) => {
  const copy = listCopies(html).findLast((candidate) => findNodeSpan(candidate.html, nodeId) !== null);
  if (!copy) return null;
  const part = partsOf(parseFields(copy.html)).find((candidate) => candidate.nodeId === nodeId);
  return { ...copy, partKey: part?.partKey ?? null };
};

/** The names of a page's placeholders still to render, repeats included. */
const listPlaceholders = (html: string) =>
  findLinkedElements(html).flatMap(({ value }) => (value && !readStamp(value) ? [value] : []));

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

/** The component with one element's text and attributes taken from a copy. Null when either lacks the element. */
export const pushPart = (component: string, copy: string, partKey: string) => {
  const own = partsOf(parseFields(copy)).find((part) => part.partKey === partKey);
  const fields = parseFields(component);
  if (!own || !partsOf(fields).some((part) => part.nodeId === partKey)) return null;
  return renderFields(component, fields, (field) => {
    const source = component.slice(field.start, field.end);
    if (field.part.nodeId !== partKey) return source;
    if (field.kind === "text") {
      const text = own.texts[field.index];
      return text === undefined || text === field.part.texts[field.index] ? source : text;
    }
    const attributes = new Map([...own.attributes].filter(([name]) => !COPY_ONLY_ATTRIBUTES.has(name)));
    return openTag(field.part, [[NODE_ID_ATTRIBUTE, partKey]], attributes);
  });
};

/**
 * A key per part of `next`. An agent that rewrites a component often drops its
 * ids, and new keys would lose what every copy changed, so a part without one
 * takes the key of the part of `previous` it is. What an element says and links
 * to decides before where it is, or a reordered nav would hand one link's
 * changes to another.
 */
const carryKeys = (next: Part[], previous: Part[]) => {
  const seen = new Set<string>();
  const keys = next.map((part) => {
    const key = part.partKey ?? part.nodeId;
    if (!key || !NODE_ID_FORMAT.test(key) || seen.has(key)) return null;
    seen.add(key);
    return key;
  });
  const indexOf = new Map([...next, ...previous].map((part) => [part, 0]));
  next.forEach((part, index) => indexOf.set(part, index));
  previous.forEach((part, index) => indexOf.set(part, index));
  const target = (part: Part) => unquote(part.attributes.get("href") ?? part.attributes.get("src")).replace(/^#$/, "");
  const sameLength = next.length === previous.length;
  const signatures: Array<(part: Part) => string | null> = [
    (part) => `${part.label}|${target(part)}`,
    (part) => part.label || null,
    (part) => target(part) || null,
    (part) => (sameLength ? String(indexOf.get(part)) : null),
  ];
  for (const signature of signatures) {
    const free = new Map<string, string[]>();
    for (const part of previous) {
      const value = signature(part);
      if (!part.nodeId || seen.has(part.nodeId) || value === null) continue;
      const name = `${part.tag}|${value}`;
      free.set(name, [...(free.get(name) ?? []), part.nodeId]);
    }
    next.forEach((part, index) => {
      const value = keys[index] === null ? signature(part) : null;
      const key = value === null ? undefined : free.get(`${part.tag}|${value}`)?.shift();
      if (!key) return;
      keys[index] = key;
      seen.add(key);
    });
  }
  return keys;
};

/** Whether the element that opens `source` closes at its very end. */
const isOneElement = (source: string, name: string) => {
  let depth = 0;
  for (const tag of scanTags(source)) {
    if (tag.name !== name || (!tag.isClosing && isSelfClosing(tag))) continue;
    depth += tag.isClosing ? -1 : 1;
    if (depth === 0) return tag.end === source.length;
  }
  return false;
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
  if (/<(?:!doctype|html|head|body)\b/i.test(source)) {
    return { ok: false, error: "Send the component's one element, not a whole page." };
  }
  const root = scanTags(source).next().value;
  if (!root || root.start !== 0 || root.isClosing || SKIPPED_TAGS.has(root.name) || isSelfClosing(root)) {
    return { ok: false, error: "A component must be one element, such as <nav>...</nav>, with any <style> inside it." };
  }
  if (!isOneElement(source, root.name)) {
    return { ok: false, error: "A component must be one closed element. Wrap the content in a single <div>." };
  }

  if (listPlaceholders(source).length > 0) {
    return { ok: false, error: "A component cannot hold another component. Write that part's markup out instead." };
  }

  const fields = parseFields(source);
  const parts = partsOf(fields);
  for (const part of parts) for (const name of COPY_ONLY_ATTRIBUTES) part.attributes.delete(name);
  const render = (links: (part: Part) => Array<[string, string | null]>) =>
    renderFields(source, fields, (field) =>
      field.kind === "tag" ? openTag(field.part, links(field.part), field.part.attributes) : source.slice(field.start, field.end),
    );
  // Measured without ids, so a component that was saved can be sent back.
  if (render(() => []).length > MAX_COMPONENT_CHARS) {
    return { ok: false, error: `A component can be at most ${MAX_COMPONENT_CHARS} characters.` };
  }

  const previousParts = previous ? partsOf(parseFields(previous)) : [];
  const keys = carryKeys(parts, previousParts);
  // The root is the root in every version, whatever its tag or key.
  const rootKey = previousParts[0]?.nodeId;
  if (rootKey && keys[0] !== rootKey) {
    const taken = keys.indexOf(rootKey);
    if (taken !== -1) keys[taken] = null;
    keys[0] = rootKey;
  }
  const keyOf = new Map(parts.map((part, index) => [part, keys[index]]));
  const prepared = stampNodeIds(render((part) => [[NODE_ID_ATTRIBUTE, keyOf.get(part) ?? null]]));
  const kept = new Set(partsOf(parseFields(prepared)).map((part) => part.nodeId));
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
      `Not filled in: ${[...new Set(unfilled)].map((name) => `"${name}"`).join(", ")}. A placeholder must be ` +
        "empty, closed, and name a component from list_components, and the filled page must fit the size limit.",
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
