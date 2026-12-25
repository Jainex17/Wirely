/**
 * Stable ids for the elements of a page, so a click on the canvas, a sidebar
 * prompt, and an MCP agent can all name the same element.
 *
 * `stampNodeIds` gives every visible element in <body> a `data-wirely-id`. It
 * keeps ids that already exist, so an element keeps its id across patches, and
 * it is deterministic, so stamping the same HTML twice gives the same string.
 * The canvas stamps every srcdoc, and the editor saves the stamped HTML the
 * first time the user picks an element, which makes the ids the server sees
 * match the ones the canvas reported. New ids are hashed from the document, not
 * counted, so when a model rewrite drops the ids the new ones do not reuse old
 * values: a stale link fails instead of finding a different element.
 *
 * `stripWirelyArtifacts` removes the attribute from anything exported.
 */

export const NODE_ID_ATTRIBUTE = "data-wirely-id";

// Elements with no box of their own, or whose content is not page markup.
export const SKIPPED_TAGS = new Set([
  "script",
  "style",
  "head",
  "html",
  "body",
  "meta",
  "link",
  "title",
  "base",
  "template",
  "noscript",
  "br",
  "wbr",
]);

// Their content is raw text, so a "<" inside them is not a tag.
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title"]);

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

// An SVG icon is one element to the user. Stamping its paths would bloat the
// page and let a click pick a path instead of the icon. A vector page's
// artboard is the exception: its paths are what the user edits. A sprite is not
// one: its paths are colors, and moving one would break its pixel grid.
export const OPAQUE_TAGS = new Set(["svg"]);
export const ARTBOARD_MARKER = /^(?![\s\S]*\sdata-wirely-pixels\b)[\s\S]*\sdata-wirely-artboard\b/i;

// Quote-aware, so a ">" inside an attribute value does not end the tag.
const TAG_PATTERN = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|<!--[\s\S]*?-->/g;
const NODE_ID_PATTERN = new RegExp(`\\s${NODE_ID_ATTRIBUTE}\\s*=\\s*["']?([^"'\\s>]+)["']?`, "i");

export interface Tag {
  start: number;
  end: number;
  name: string;
  isClosing: boolean;
  attributes: string;
}

/** Every tag in document order, skipping comments and the content of raw text elements. */
export function* scanTags(html: string): Generator<Tag> {
  const pattern = new RegExp(TAG_PATTERN.source, "g");
  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    if (!match[2]) continue;
    const tag: Tag = {
      start: match.index,
      end: match.index + match[0].length,
      name: match[2].toLowerCase(),
      isClosing: match[1] === "/",
      attributes: match[3] ?? "",
    };
    yield tag;
    if (!tag.isClosing && RAW_TEXT_TAGS.has(tag.name)) {
      const close = html.toLowerCase().indexOf(`</${tag.name}`, tag.end);
      if (close === -1) return;
      pattern.lastIndex = close;
    }
  }
}

export const readNodeId = (attributes: string) => NODE_ID_PATTERN.exec(attributes)?.[1] ?? null;

export const isSelfClosing = (tag: Tag) =>
  VOID_TAGS.has(tag.name) || tag.attributes.trimEnd().endsWith("/");

/** Where `tag`'s element closes. A void element closes where it opens. */
const findElementClose = (tag: Tag, tags: Generator<Tag>) => {
  if (isSelfClosing(tag)) return { closeStart: tag.end, end: tag.end };
  let depth = 1;
  for (const next of tags) {
    if (next.name !== tag.name || (!next.isClosing && isSelfClosing(next))) continue;
    depth += next.isClosing ? -1 : 1;
    if (depth === 0) return { closeStart: next.start, end: next.end };
  }
  return null;
};

/**
 * Walks the visible elements of <body>, calling `visit` with each opening tag.
 * Elements inside an opaque element such as <svg> are skipped.
 */
const forEachVisibleElement = (html: string, visit: (tag: Tag) => void) => {
  let inBody = !/<body\b/i.test(html);
  let opaque: { name: string; depth: number } | null = null;
  for (const tag of scanTags(html)) {
    if (tag.name === "body") {
      inBody = !tag.isClosing;
      continue;
    }
    if (!inBody) continue;
    if (opaque) {
      if (tag.name === opaque.name && (tag.isClosing || !isSelfClosing(tag))) {
        opaque.depth += tag.isClosing ? -1 : 1;
      }
      if (opaque.depth === 0) opaque = null;
      continue;
    }
    if (tag.isClosing || SKIPPED_TAGS.has(tag.name)) continue;
    visit(tag);
    if (OPAQUE_TAGS.has(tag.name) && !isSelfClosing(tag) && !ARTBOARD_MARKER.test(tag.attributes)) {
      opaque = { name: tag.name, depth: 1 };
    }
  }
};

// FNV-1a. It only has to spread ids apart, not resist anyone.
export const hashString = (value: string, seed = 0x811c9dc5) => {
  let hash = seed;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

/** Node ids are short lowercase base36 strings. */
export const NODE_ID_FORMAT = /^[a-z0-9]{1,12}$/;

/**
 * Gives every visible element without a unique `data-wirely-id` one. A
 * duplicate, as when an agent copies a card, keeps its first holder and the
 * rest get new ids.
 */
export const stampNodeIds = (html: string) => {
  if (!html) return html;

  const taken = new Set<string>();
  forEachVisibleElement(html, (tag) => {
    const id = readNodeId(tag.attributes);
    if (id) taken.add(id);
  });
  const seed = hashString(html);
  let counter = 0;
  const nextId = () => {
    let id = "";
    do {
      counter += 1;
      id = hashString(String(counter), seed).toString(36);
    } while (taken.has(id));
    taken.add(id);
    return id;
  };

  const seen = new Set<string>();
  const edits: Array<{ start: number; end: number; text: string }> = [];
  forEachVisibleElement(html, (tag) => {
    const id = readNodeId(tag.attributes);
    if (id && !seen.has(id)) {
      seen.add(id);
      return;
    }
    const nameEnd = tag.start + 1 + tag.name.length;
    const attribute = ` ${NODE_ID_ATTRIBUTE}="${nextId()}"`;
    if (id) {
      // A duplicate: swap its id for the new one in place.
      const match = NODE_ID_PATTERN.exec(tag.attributes);
      if (!match) return;
      const start = nameEnd + match.index;
      edits.push({ start, end: start + match[0].length, text: attribute });
    } else {
      edits.push({ start: nameEnd, end: nameEnd, text: attribute });
    }
  });

  // Edits come in document order. Joining the pieces once keeps this linear;
  // splicing each edit into the string copied the whole page per element.
  const parts: string[] = [];
  let last = 0;
  for (const edit of edits) {
    parts.push(html.slice(last, edit.start), edit.text);
    last = edit.end;
  }
  parts.push(html.slice(last));
  return parts.join("");
};

/** Every visible element's id, opening tag without it, and the text right after that tag. */
const readElements = (html: string) => {
  const elements: Array<{ insertAt: number; id: string | null; open: string; text: string }> = [];
  forEachVisibleElement(html, (tag) => {
    const next = html.indexOf("<", tag.end);
    elements.push({
      insertAt: tag.start + 1 + tag.name.length,
      id: readNodeId(tag.attributes),
      open: `${tag.name}${tag.attributes.replace(NODE_ID_PATTERN, "")}`,
      text: html.slice(tag.end, next === -1 ? undefined : next).trim(),
    });
  });
  return elements;
};

/**
 * Gives the elements of `html` the ids they have in `from`, an earlier version
 * of the page. New ids come from the whole document, so the same element gets
 * another one after any change elsewhere, and an edit made on `from` would not
 * find it. Only when every element is plainly the same one with at most its
 * text or its attributes changed. Otherwise `html` comes back as it is, since an
 * edit that finds nothing is safer than one that lands on the wrong element.
 */
export const carryNodeIds = (html: string, from: string) => {
  const before = readElements(from);
  const after = readElements(html);
  if (before.length !== after.length) return html;
  const texts = new Set(before.map((element) => element.text).filter(Boolean));
  const opens = new Set(before.map((element) => element.open));
  const isSame = after.every(({ id, open, text }, index) => {
    const old = before[index];
    if (id !== null && id !== old.id) return false;
    if (open.split(/\s/, 1)[0] !== old.open.split(/\s/, 1)[0]) return false;
    // Something that was elsewhere before means elements moved.
    if (text !== old.text) return open === old.open && !texts.has(text);
    return open === old.open || !opens.has(open);
  });
  if (!isSame) return html;
  const parts: string[] = [];
  let last = 0;
  after.forEach(({ id, insertAt }, index) => {
    const carried = before[index].id;
    if (id !== null || carried === null) return;
    parts.push(html.slice(last, insertAt), ` ${NODE_ID_ATTRIBUTE}="${carried}"`);
    last = insertAt;
  });
  return parts.join("") + html.slice(last);
};

const nodeIds = (html: string) => new Set(readElements(html).flatMap(({ id }) => id ?? []));

/**
 * An edit that adds elements gets new ids each time it runs. When it ran again
 * on a newer version of the page, this gives what it added the ids from the
 * first run, which the selection and any later edit already use.
 */
export const keepAddedNodeIds = (
  repeated: { before: string; after: string },
  first: { before: string; after: string },
) => {
  const added = ({ before, after }: { before: string; after: string }) => {
    const known = nodeIds(before);
    return [...nodeIds(after)].filter((id) => !known.has(id));
  };
  const from = added(repeated);
  const to = added(first);
  const taken = nodeIds(repeated.after);
  if (from.length !== to.length || to.some((id) => taken.has(id))) return repeated.after;
  const renamed = new Map(from.map((id, index) => [id, to[index]]));
  return repeated.after.replace(
    new RegExp(`(\\s${NODE_ID_ATTRIBUTE}=")([a-z0-9]+)"`, "g"),
    (match, start: string, id: string) => (renamed.has(id) ? `${start}${renamed.get(id)}"` : match),
  );
};

export interface NodeSpan {
  /** Start of the opening tag. */
  start: number;
  /** End of the opening tag, where the content starts. */
  openEnd: number;
  /** Start of the closing tag, where the content ends. Equals `openEnd` for a void element. */
  closeStart: number;
  /** End of the closing tag. */
  end: number;
}

/** Where the element with `nodeId` sits in `html`, or null when it is not there. */
export const findNodeSpan = (html: string, nodeId: string): NodeSpan | null => {
  const tags = scanTags(html);
  for (const tag of tags) {
    if (tag.isClosing || readNodeId(tag.attributes) !== nodeId) continue;
    const close = findElementClose(tag, tags);
    return close ? { start: tag.start, openEnd: tag.end, ...close } : null;
  }
  return null;
};

/** The element's exact source, or null when it is not in the page. */
export const getNodeHtml = (html: string, nodeId: string) => {
  const span = findNodeSpan(html, nodeId);
  return span ? html.slice(span.start, span.end) : null;
};

// Past this the element is most of the page, so the model gets its opening tag
// to locate it and reads the rest from the page HTML it already has.
const MAX_SCOPED_NODE_CHARS = 20_000;

/**
 * Narrows a page edit prompt to one element. Returns the prompt unchanged when
 * the element is not in `html`, so a stale pick falls back to a page edit.
 */
export const scopePromptToNode = (prompt: string, html: string, nodeId: string) => {
  const span = nodeId ? findNodeSpan(html, nodeId) : null;
  if (!span) return prompt;
  const source =
    span.end - span.start > MAX_SCOPED_NODE_CHARS
      ? html.slice(span.start, span.openEnd)
      : html.slice(span.start, span.end);
  return [
    prompt,
    "",
    `Apply this only to the element with ${NODE_ID_ATTRIBUTE}="${nodeId}" shown below. ` +
      `Leave the rest of the page exactly as it is, and keep that ${NODE_ID_ATTRIBUTE} attribute.`,
    source,
  ].join("\n");
};

/** The editor URL for one element, which an MCP agent resolves with get_page's nodeId. */
export const buildNodeLink = ({
  origin,
  projectId,
  pageId,
  nodeId,
}: {
  origin: string;
  projectId: string;
  pageId: string;
  nodeId: string;
}) =>
  `${origin}/wire/${encodeURIComponent(projectId)}?page=${encodeURIComponent(pageId)}&node=${encodeURIComponent(nodeId)}`;

/** Reads the page and element an editor URL points at. */
export const readNodeLink = (search: string) => {
  const params = new URLSearchParams(search);
  const pageId = params.get("page");
  if (!pageId) return null;
  const nodeId = params.get("node");
  return { pageId, nodeId: nodeId && NODE_ID_FORMAT.test(nodeId) ? nodeId : null };
};

/**
 * The two pages a compare link names, as `?compare=<designId>,<buildId>` from
 * a build check. Null when the link names fewer or more than two, or the same
 * page twice.
 */
export const readCompareLink = (search: string): [string, string] | null => {
  const ids = (new URLSearchParams(search).get("compare") ?? "").split(",").map((id) => id.trim());
  return ids.length === 2 && ids[0] && ids[1] && ids[0] !== ids[1] ? [ids[0], ids[1]] : null;
};

const BUILD_TITLE_PREFIX = "Build: ";

/**
 * The page to compare `pageId` with when the user opens the compare view from
 * its menu: its build capture, or the design a build came from, else the next
 * page that is not a vector artboard.
 */
export const pickComparePartner = (
  pages: ReadonlyArray<{ id: string; title: string; deviceType?: string }>,
  pageId: string,
) => {
  const page = pages.find((entry) => entry.id === pageId);
  if (!page) return null;
  const others = pages.filter((entry) => entry.id !== pageId && entry.deviceType !== "vector");
  const paired = page.title.startsWith(BUILD_TITLE_PREFIX)
    ? others.find((entry) => entry.title === page.title.slice(BUILD_TITLE_PREFIX.length))
    : others.find((entry) => entry.title === `${BUILD_TITLE_PREFIX}${page.title}`);
  if (paired) return paired.id;
  const index = pages.indexOf(page);
  const next = others.find((entry) => pages.indexOf(entry) > index) ?? others[0];
  return next?.id ?? null;
};

const escapeText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// The entities generated copy uses. Text with any other named entity is left
// read-only rather than saved back wrong.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  middot: "\u00b7",
  bull: "\u2022",
  times: "\u00d7",
  rarr: "\u2192",
  larr: "\u2190",
  euro: "\u20ac",
  pound: "\u00a3",
};

/** Decodes text content, or null when it holds an entity this does not know. */
const decodeText = (value: string) => {
  let unknown = false;
  const decoded = value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      if (Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
    } else if (name.toLowerCase() in NAMED_ENTITIES) {
      return NAMED_ENTITIES[name.toLowerCase()];
    }
    unknown = true;
    return entity;
  });
  return unknown ? null : decoded;
};

/**
 * The element's text when its content is text only, which is the case the
 * inspector can edit without a model. Null for an element with child tags.
 */
export const getNodeText = (html: string, nodeId: string) => {
  const span = findNodeSpan(html, nodeId);
  if (!span || span.closeStart === span.openEnd) return null;
  const content = html.slice(span.openEnd, span.closeStart);
  return content.includes("<") ? null : (decodeText(content)?.trim() ?? null);
};

/** Replaces a text-only element's content with `text`. Null when the element cannot take it. */
export const setNodeText = (html: string, nodeId: string, text: string) => {
  if (getNodeText(html, nodeId) === null) return null;
  const span = findNodeSpan(html, nodeId);
  if (!span) return null;
  return html.slice(0, span.openEnd) + escapeText(text) + html.slice(span.closeStart);
};

export type NodeColorProperty = "text" | "bg";

/** Hold an element's own inline color while one set in the inspector replaces it. */
export const INLINE_COLOR_ATTRIBUTES = {
  text: "data-wirely-inline-text",
  bg: "data-wirely-inline-bg",
} as const satisfies Record<NodeColorProperty, string>;

const TAILWIND_COLOR_NAMES =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

// Unprefixed color utilities only: `hover:text-white` and `text-lg` stay.
export const colorClassPattern = (property: NodeColorProperty) =>
  new RegExp(
    `^${property}-(?:(?:${TAILWIND_COLOR_NAMES})-\\d{2,3}|white|black|transparent|current|inherit|\\[(?:#|rgb|hsl|oklch|color)[^\\]]*\\])(?:\\/\\S+)?$`,
  );

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * Sets the element's text or background color by swapping its Tailwind color
 * class for an arbitrary value, matching how generated pages are styled. A
 * null color removes the override, which is the way back.
 */
export const setNodeColor = (
  html: string,
  nodeId: string,
  property: NodeColorProperty,
  color: string | null,
) => {
  if (color !== null && !HEX_COLOR.test(color)) return null;
  const span = findNodeSpan(html, nodeId);
  if (!span) return null;

  // An inline color would win over the class, so it is set inline too, last,
  // which leaves an image in a `background` shorthand alone. The value it had
  // is kept on the element for the way back.
  const inline = splitDeclarations(unescapeAttribute(getNodeAttribute(html, nodeId, "style") ?? ""));
  const name = property === "text" ? "color" : "background-color";
  const rest = inline.filter((declaration) => declarationName(declaration) !== name);
  const original = getNodeAttribute(html, nodeId, INLINE_COLOR_ATTRIBUTES[property]);
  if (color === null && original !== null) {
    const value = unescapeAttribute(original);
    const restored = [...rest, ...(value ? [`${name}: ${value}`] : [])].join("; ");
    const next = setNodeAttribute(html, nodeId, "style", restored);
    return next && removeNodeAttribute(next, nodeId, INLINE_COLOR_ATTRIBUTES[property]);
  }
  if (color !== null && inline.some((declaration) => [name, name.split("-")[0]].includes(declarationName(declaration)))) {
    const current = inline.findLast((declaration) => declarationName(declaration) === name) ?? "";
    const next = setNodeAttribute(html, nodeId, "style", [...rest, `${name}: ${color.toLowerCase()}`].join("; "));
    return next === null || original !== null
      ? next
      : setNodeAttribute(next, nodeId, INLINE_COLOR_ATTRIBUTES[property], current.slice(current.indexOf(":") + 1).trim());
  }

  const openTag = html.slice(span.start, span.openEnd);
  const classMatch = /\sclass\s*=\s*("([^"]*)"|'([^']*)')/i.exec(openTag);
  if (!classMatch && color === null) return html;
  const classes = (classMatch?.[2] ?? classMatch?.[3] ?? "").split(/\s+/).filter(Boolean);
  const pattern = colorClassPattern(property);
  const nextClasses = [
    ...classes.filter((name) => !pattern.test(name)),
    ...(color ? [`${property}-[${color.toLowerCase()}]`] : []),
  ].join(" ");

  const nextOpenTag = classMatch
    ? openTag.slice(0, classMatch.index) +
      ` class="${nextClasses}"` +
      openTag.slice(classMatch.index + classMatch[0].length)
    : openTag.replace(/\s*\/?>$/, (end) => ` class="${nextClasses}"${end}`);
  return html.slice(0, span.start) + nextOpenTag + html.slice(span.openEnd);
};

export const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Sets one attribute on the element's opening tag, adding it when missing. Null when the element is gone. */
export const setNodeAttribute = (html: string, nodeId: string, name: string, value: string) => {
  const span = findNodeSpan(html, nodeId);
  if (!span) return null;
  const openTag = html.slice(span.start, span.openEnd);
  const attribute = ` ${name}="${escapeAttribute(value)}"`;
  const match = new RegExp(`\\s${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, "i").exec(openTag);
  const nextOpenTag = match
    ? openTag.slice(0, match.index) + attribute + openTag.slice(match.index + match[0].length)
    : openTag.replace(/\s*\/?>$/, (end) => `${attribute}${end}`);
  return html.slice(0, span.start) + nextOpenTag + html.slice(span.openEnd);
};

// One attribute at a time, so a name inside another attribute's value, like
// "hidden" in class="md:hidden", never matches.
const ATTRIBUTE_PATTERN = /\s+([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g;

/** Removes one attribute from the element's opening tag. Null when the element is gone. */
export const removeNodeAttribute = (html: string, nodeId: string, name: string) => {
  const span = findNodeSpan(html, nodeId);
  if (!span) return null;
  const openTag = html.slice(span.start, span.openEnd);
  const nameEnd = /^<[a-zA-Z][a-zA-Z0-9-]*/.exec(openTag)?.[0].length ?? 0;
  const attributes = openTag.slice(nameEnd).replace(ATTRIBUTE_PATTERN, (match, attribute: string) =>
    attribute.toLowerCase() === name.toLowerCase() ? "" : match,
  );
  return html.slice(0, span.start) + openTag.slice(0, nameEnd) + attributes + html.slice(span.openEnd);
};

/** One attribute's value on the element's opening tag, or null. */
export const getNodeAttribute = (html: string, nodeId: string, name: string) => {
  const span = findNodeSpan(html, nodeId);
  if (!span) return null;
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(
    html.slice(span.start, span.openEnd),
  );
  return match ? (match[2] ?? match[3] ?? "") : null;
};

/** The inline style properties the inspector edits, and the values each accepts. */
/** The shadows the Design tab offers, matching Tailwind's shadow-sm to shadow-xl. */
export const SHADOW_PRESETS = {
  None: "none",
  Small: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  Medium: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
  Large: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
  "Extra large": "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
} as const;

const shadowValues = new Set<string>(Object.values(SHADOW_PRESETS));

/** A two-stop gradient the Design tab can set over an element's fill. */
export interface Gradient {
  kind: "linear" | "radial";
  /** Degrees, used by linear only. */
  angle: number;
  from: string;
  to: string;
}

const GRADIENT_PATTERN =
  /^(?:linear-gradient\((\d{1,3})deg, (#[0-9a-f]{6}), (#[0-9a-f]{6})\)|radial-gradient\(circle, (#[0-9a-f]{6}), (#[0-9a-f]{6})\))$/i;

export const formatGradient = ({ kind, angle, from, to }: Gradient) =>
  kind === "linear"
    ? `linear-gradient(${angle}deg, ${from}, ${to})`
    : `radial-gradient(circle, ${from}, ${to})`;

/** Null for anything the Design tab did not write, like an agent's url() or multi-stop gradient. */
export const parseGradient = (value: string): Gradient | null => {
  const match = GRADIENT_PATTERN.exec(value);
  if (!match) return null;
  if (match[1] !== undefined) {
    const angle = Number(match[1]);
    return angle <= 360 ? { kind: "linear", angle, from: match[2], to: match[3] } : null;
  }
  return { kind: "radial", angle: 180, from: match[4], to: match[5] };
};

export const NODE_STYLE_PROPERTIES = {
  "box-shadow": { test: (value: string) => shadowValues.has(value) },
  "background-image": { test: (value: string) => parseGradient(value) !== null },
  width: /^\d{1,4}(?:\.\d{1,2})?px$/,
  height: /^\d{1,4}(?:\.\d{1,2})?px$/,
  opacity: /^(?:0(?:\.\d{1,2})?|1)$/,
  left: /^-?\d{1,5}(?:\.\d{1,2})?px$/,
  top: /^-?\d{1,5}(?:\.\d{1,2})?px$/,
  "font-size": /^\d{1,3}(?:\.\d{1,2})?px$/,
  "font-weight": /^[1-9]00$/,
  "padding-block": /^\d{1,3}(?:\.\d{1,2})?px$/,
  "padding-inline": /^\d{1,3}(?:\.\d{1,2})?px$/,
  gap: /^\d{1,3}(?:\.\d{1,2})?px$/,
  "border-radius": /^\d{1,4}(?:\.\d{1,2})?px$/,
} as const;

export type NodeStyleProperty = keyof typeof NODE_STYLE_PROPERTIES;

export const unescapeAttribute = (value: string) =>
  value
    .replace(/&(?:quot|#0*34|#x0*22);/gi, '"')
    .replace(/&(?:apos|#0*39|#x0*27);/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Splits a style attribute on the semicolons that end declarations, not those inside url() or quotes. */
export const splitDeclarations = (style: string) => {
  const declarations: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let index = 0; index < style.length; index += 1) {
    const char = style[index];
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    } else if (char === ";" && depth === 0) {
      declarations.push(style.slice(start, index));
      start = index + 1;
    }
  }
  declarations.push(style.slice(start));
  return declarations.map((declaration) => declaration.trim()).filter(Boolean);
};

export const declarationName = (declaration: string) =>
  declaration.slice(0, declaration.indexOf(":")).trim().toLowerCase();

/** The inline values the inspector set on the element, by property. */
export const getNodeStyle = (html: string, nodeId: string) => {
  const style = unescapeAttribute(getNodeAttribute(html, nodeId, "style") ?? "");
  const values: Partial<Record<NodeStyleProperty, string>> = {};
  for (const declaration of splitDeclarations(style)) {
    const name = declarationName(declaration);
    if (name in NODE_STYLE_PROPERTIES) {
      values[name as NodeStyleProperty] = declaration.slice(declaration.indexOf(":") + 1).trim();
    }
  }
  return values;
};

/**
 * Sets one inline style declaration on the element, or removes it when `value`
 * is null. Inline so it wins over the page's classes whether or not the page
 * uses Tailwind. Null when the element is gone or the value is not allowed.
 */
export const setNodeStyle = (
  html: string,
  nodeId: string,
  property: NodeStyleProperty,
  value: string | null,
) => {
  if (value !== null && !NODE_STYLE_PROPERTIES[property].test(value)) return null;
  const current = getNodeAttribute(html, nodeId, "style");
  if (current === null && findNodeSpan(html, nodeId) === null) return null;
  const declarations = splitDeclarations(unescapeAttribute(current ?? "")).filter(
    (declaration) => declarationName(declaration) !== property,
  );
  if (value !== null) declarations.push(`${property}: ${value}`);
  if (declarations.length === 0 && current === null) return html;
  return setNodeAttribute(html, nodeId, "style", declarations.join("; "));
};

interface NodeSummary {
  openTag: string;
  /** The content of an element with no child tags, which is its text. */
  text: string | null;
  /** The nearest ancestor with an id, or null at the top. */
  parent: string | null;
  /** The whole element's source, for reporting an added element. */
  source: string;
}

/** Every element with a node id, in one pass, keyed by id, plus each parent's child order. */
const summarizeNodes = (html: string) => {
  const nodes = new Map<string, NodeSummary>();
  const childOrder = new Map<string | null, string[]>();
  const open: Array<{ name: string; id: string | null; start: number; openEnd: number }> = [];
  for (const tag of scanTags(html)) {
    if (!tag.isClosing) {
      const id = readNodeId(tag.attributes);
      if (id && !nodes.has(id)) {
        const parent = open.findLast((entry) => entry.id)?.id ?? null;
        const source = isSelfClosing(tag) ? html.slice(tag.start, tag.end) : "";
        nodes.set(id, { openTag: html.slice(tag.start, tag.end), text: null, parent, source });
        childOrder.set(parent, [...(childOrder.get(parent) ?? []), id]);
      }
      if (!isSelfClosing(tag)) open.push({ name: tag.name, id, start: tag.start, openEnd: tag.end });
      continue;
    }
    const index = open.findLastIndex((entry) => entry.name === tag.name);
    if (index === -1) continue;
    const [entry] = open.splice(index);
    const node = entry.id ? nodes.get(entry.id) : undefined;
    if (!node) continue;
    node.source = html.slice(entry.start, tag.end);
    const content = html.slice(entry.openEnd, tag.start);
    if (!content.includes("<")) node.text = content.trim();
  }
  return { nodes, childOrder };
};

/** The items of `a` outside a longest common subsequence with `b`: the ones that changed place. */
const outOfOrder = (a: string[], b: string[]) => {
  const lengths = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i][j] =
        a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const kept = new Set<string>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      kept.add(a[i]);
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return a.filter((id) => !kept.has(id));
};

export interface NodeChange {
  nodeId: string;
  /** The opening tag and text before, or null when the element is new. */
  before: string | null;
  /** The opening tag and text now, the whole element when it is new, or null when it was removed. */
  after: string | null;
  /** Where a moved element sits now: its parent's id (null at the top) and the sibling it follows. */
  movedTo?: { parent: string | null; after: string | null };
}

const describeNode = (node: NodeSummary) =>
  node.text ? `${node.openTag}${node.text}` : node.openTag;

/**
 * The elements whose opening tag or text differ between two versions of a
 * page, matched by node id, plus the ones that moved. An added or removed
 * subtree is reported once, at its top. Both sides are stamped first, so HTML
 * saved before the editor stamped it still lines up with the stamped version.
 */
export const diffPageNodes = (beforeHtml: string, afterHtml: string): NodeChange[] => {
  const before = summarizeNodes(stampNodeIds(beforeHtml));
  const after = summarizeNodes(stampNodeIds(afterHtml));

  const moved = new Set<string>();
  for (const [nodeId, node] of after.nodes) {
    const previous = before.nodes.get(nodeId);
    if (previous && previous.parent !== node.parent) moved.add(nodeId);
  }
  for (const [parent, order] of after.childOrder) {
    const stayed = order.filter((id) => before.nodes.get(id)?.parent === parent);
    const previousOrder = (before.childOrder.get(parent) ?? []).filter((id) => stayed.includes(id));
    for (const id of outOfOrder(stayed, previousOrder)) moved.add(id);
  }

  const changes: NodeChange[] = [];
  for (const [nodeId, node] of before.nodes) {
    const next = after.nodes.get(nodeId);
    if (!next) {
      if (node.parent && !after.nodes.has(node.parent) && before.nodes.has(node.parent)) continue;
      changes.push({ nodeId, before: describeNode(node), after: null });
      continue;
    }
    const isMoved = moved.has(nodeId);
    if (!isMoved && describeNode(node) === describeNode(next)) continue;
    const siblings = after.childOrder.get(next.parent) ?? [];
    changes.push({
      nodeId,
      before: describeNode(node),
      after: describeNode(next),
      ...(isMoved
        ? { movedTo: { parent: next.parent, after: siblings[siblings.indexOf(nodeId) - 1] ?? null } }
        : {}),
    });
  }
  for (const [nodeId, node] of after.nodes) {
    if (before.nodes.has(nodeId)) continue;
    if (node.parent && !before.nodes.has(node.parent)) continue;
    changes.push({ nodeId, before: null, after: node.source });
  }
  return changes;
};
