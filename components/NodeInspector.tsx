"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  BetweenHorizontalStart,
  Blend,
  Component,
  Link2,
  Loader2,
  MoveHorizontal,
  MoveVertical,
  Palette,
  RotateCcw,
  Square,
  SquareRoundCorner,
  Type,
  Unlink,
  X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { toast } from "@/components/ui/sonner";
import { COMPONENT_NAME_FORMAT, findCopy, listCopies, pushPart } from "@/lib/components";
import { previewNode } from "@/lib/nodePicker";
import {
  buildNodeLink,
  getNodeAttribute,
  getNodeStyle,
  getNodeText,
  findNodeSpan,
  formatGradient,
  getNodeHtml,
  type Gradient,
  INLINE_COLOR_ATTRIBUTES,
  NODE_STYLE_PROPERTIES,
  type NodeColorProperty,
  type NodeStyleProperty,
  parseGradient,
  setNodeColor,
  setNodeStyle,
  setNodeText,
  SHADOW_PRESETS,
  stampNodeIds,
} from "@/lib/pageNodes";
import {
  BACK_TARGET,
  CLOSE_TARGET,
  PAGE_TRANSITIONS,
  type PageAction,
  type PageLink,
  type PageLinkOptions,
  type PageTransition,
  parsePageAction,
  parsePageTransition,
  readPageLinks,
  setPageLink,
} from "@/lib/prototypeFlow";
import {
  applyPartToAllCopies,
  commitPageEdit,
  createComponent,
  detachSelectedCopy,
  resetCopy,
} from "@/store/pageEdits";
import { copiesOnPages } from "@/store/pageCopies";
import { type SelectedNode, useEditorStore } from "@/store/useEditorStore";

// Commits a color or style once the control has been still this long, so
// dragging through the palette or holding an arrow key saves once.
const COMMIT_DELAY_MS = 500;

const FONT_WEIGHTS = ["100", "200", "300", "400", "500", "600", "700", "800", "900"];

interface NodeInspectorProps {
  projectId: string;
  /** "panel" is the full Design tab. "chip" is the header alone, above the chat prompt. */
  variant: "panel" | "chip";
}

/**
 * The picked element. The Design tab shows its properties in sections laid
 * out like Figma's design panel, and the chat shows its header as a chip,
 * because the prompt then edits only this element. Text,
 * colors, and box styles change here directly, with no model call, and the
 * link lets an MCP agent find the same element.
 */
export default function NodeInspector({ projectId, variant }: NodeInspectorProps) {
  const { selectedNode, pageTitle, pageHtml } = useEditorStore(
    useShallow((state) => {
      const page = state.pages.find((candidate) => candidate.id === state.selectedNode?.pageId);
      return {
        selectedNode: state.selectedNode,
        pageTitle: page?.title ?? "",
        pageHtml: page?.iframeHtml ?? "",
      };
    }),
  );
  // The canvas stamps ids before the editor has saved them, so lookups run on
  // the stamped HTML the frame is showing.
  const source = useMemo(() => stampNodeIds(pageHtml), [pageHtml]);
  if (!selectedNode) {
    return variant === "panel" ? (
      <p className="px-3 py-4 text-xs text-muted-foreground">
        Pick an element on a frame with the element tool (E) to see and edit its properties.
      </p>
    ) : null;
  }
  const exists = findNodeSpan(source, selectedNode.nodeId) !== null;
  const text = exists ? getNodeText(source, selectedNode.nodeId) : null;
  // Reset only undoes a color set here, an arbitrary value class or a replaced inline color.
  const classes = ` ${getNodeAttribute(source, selectedNode.nodeId, "class") ?? ""}`;
  const isInline = (property: NodeColorProperty) =>
    getNodeAttribute(source, selectedNode.nodeId, INLINE_COLOR_ATTRIBUTES[property]) !== null;
  const overrides = {
    text: classes.includes(" text-[#") || isInline("text"),
    bg: classes.includes(" bg-[#") || isInline("bg"),
  };
  const inlineStyles = exists ? getNodeStyle(source, selectedNode.nodeId) : {};
  const link = readPageLinks(source).find((candidate) => candidate.nodeId === selectedNode.nodeId) ?? null;

  return (
    <NodeInspectorCard
      // A new element, or its text changed by anything else, resets the drafts.
      key={`${selectedNode.pageId}:${selectedNode.nodeId}:${text}`}
      node={selectedNode}
      pageTitle={pageTitle}
      source={source}
      exists={exists}
      text={text}
      overrides={overrides}
      inlineStyles={inlineStyles}
      link={link}
      showColors={!selectedNode.isSvg}
      projectId={projectId}
      variant={variant}
    />
  );
}

function NodeInspectorCard({
  node,
  pageTitle,
  source,
  exists,
  text,
  overrides,
  inlineStyles,
  link,
  showColors,
  projectId,
  variant,
}: {
  node: SelectedNode;
  pageTitle: string;
  /** The page's stamped HTML. */
  source: string;
  exists: boolean;
  /** Null when the element holds other elements, so its text is not editable here. */
  text: string | null;
  /** Which colors carry a value set here, so reset has something to undo. */
  overrides: Record<NodeColorProperty, boolean>;
  /** Style values set here, which win over the page's classes. */
  inlineStyles: Partial<Record<NodeStyleProperty, string>>;
  /** The element's hotspot link for the play view, or null. */
  link: PageLink | null;
  /** False for SVG elements, which take fill and stroke instead of CSS colors and box styles. */
  showColors: boolean;
} & NodeInspectorProps) {
  const { pageId, nodeId } = node;
  const [draftText, setDraftText] = useState(text ?? "");
  const [colors, setColors] = useState<Record<NodeColorProperty, string | null>>({
    text: node.color,
    bg: node.background,
  });

  const commit = (edit: (html: string) => string | null) =>
    commitPageEdit(projectId, pageId, edit);

  // One pending edit per control. Moving to another control saves the first.
  const pendingRef = useRef<{ key: string; edit: (html: string) => string | null } | null>(null);
  const timerRef = useRef(0);
  const flushPending = () => {
    window.clearTimeout(timerRef.current);
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) void commit(pending.edit);
  };
  const flushPendingRef = useRef(flushPending);
  useEffect(() => {
    flushPendingRef.current = flushPending;
  });
  // Leaving the element mid-drag still saves the value the user landed on.
  useEffect(() => () => flushPendingRef.current(), []);

  const scheduleCommit = (key: string, edit: (html: string) => string | null) => {
    if (pendingRef.current && pendingRef.current.key !== key) flushPending();
    pendingRef.current = { key, edit };
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(flushPending, COMMIT_DELAY_MS);
  };

  const changeColor = (property: NodeColorProperty, color: string) => {
    setColors((current) => ({ ...current, [property]: color }));
    previewNode({ pageId, nodeId, ...(property === "text" ? { color } : { background: color }) });
    scheduleCommit(property, (html) => setNodeColor(html, nodeId, property, color));
  };

  /** An empty value removes the one set here, so the page's own style shows again. */
  const changeStyle = (property: NodeStyleProperty, value: string) => {
    previewNode({ pageId, nodeId, style: { [property]: value } });
    scheduleCommit(property, (html) => setNodeStyle(html, nodeId, property, value || null));
  };

  const resetColor = (property: NodeColorProperty) => {
    if (pendingRef.current?.key === property) pendingRef.current = null;
    flushPending();
    // Clears an unsaved preview too, which the saved HTML never had.
    previewNode({ pageId, nodeId, ...(property === "text" ? { color: "" } : { background: "" }) });
    setColors((current) => ({
      ...current,
      [property]: property === "text" ? node.color : node.background,
    }));
    void commit((html) => setNodeColor(html, nodeId, property, null));
  };

  const copyLink = async () => {
    // The link only resolves once the stamped ids are on the server.
    commit((html) => html);
    try {
      await navigator.clipboard.writeText(
        buildNodeLink({ origin: window.location.origin, projectId, pageId, nodeId }),
      );
      toast.success("Element link copied. Paste it to your agent with what to change.");
    } catch {
      toast.error("Could not copy the link. Check clipboard permissions.");
    }
  };

  const numberField = (property: NumberStyleProperty, prefix: ReactNode, label: string) => (
    <StyleField
      key={property}
      prefix={prefix}
      label={label}
      property={property}
      inline={inlineStyles[property]}
      computed={node.styles?.[property]}
      onChange={(value) => changeStyle(property, value)}
    />
  );

  const header = (
    <div className="flex items-center gap-1.5 py-1.5 pl-2.5 pr-1.5">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" aria-hidden />
      <span className="shrink-0 font-mono text-foreground">&lt;{node.tag || "element"}&gt;</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">in {pageTitle}</span>
      <button
        type="button"
        onClick={() => void copyLink()}
        disabled={!exists}
        data-tip="Copy element link for your agent"
        aria-label="Copy element link"
        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        <Link2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => useEditorStore.getState().setSelectedNode(null)}
        data-tip="Clear selection (Esc)"
        aria-label="Clear element selection"
        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  if (variant === "chip") {
    return <div className="mb-2 rounded-lg border border-border bg-card text-xs">{header}</div>;
  }

  return (
    <div className="text-xs">
      {header}

      {!exists ? (
        <p className="border-t border-border px-2.5 py-2 text-muted-foreground">
          This element is no longer on the frame. Pick another one with the element tool (E).
        </p>
      ) : (
        <>
          <ComponentSection
            projectId={projectId}
            node={node}
            source={source}
            onBeforeAction={flushPending}
          />
          {text !== null ? (
            <Section title="Content">
              <textarea
                value={draftText}
                rows={2}
                aria-label="Element text"
                onChange={(event) => {
                  setDraftText(event.target.value);
                  previewNode({ pageId, nodeId, text: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
                onBlur={() => {
                  if (draftText !== text) {
                    void commit((html) => setNodeText(html, nodeId, draftText));
                  }
                }}
                className="block w-full resize-none rounded-md bg-muted/60 px-2 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </Section>
          ) : null}
          {showColors ? (
            <>
              <Section title="Layout">
                <div className="grid grid-cols-2 gap-1.5">
                  {numberField("width", "W", "Width")}
                  {numberField("height", "H", "Height")}
                  {numberField("padding-inline", <MoveHorizontal className="h-3 w-3" />, "Horizontal padding")}
                  {numberField("padding-block", <MoveVertical className="h-3 w-3" />, "Vertical padding")}
                  {numberField("gap", <BetweenHorizontalStart className="h-3 w-3" />, "Gap between children")}
                </div>
              </Section>
              <Section title="Typography">
                <div className="grid grid-cols-2 gap-1.5">
                  {numberField("font-size", <Type className="h-3 w-3" />, "Font size")}
                  <WeightField
                    inline={inlineStyles["font-weight"]}
                    computed={node.styles?.["font-weight"]}
                    onChange={(value) => changeStyle("font-weight", value)}
                  />
                </div>
                <ColorRow
                  label="Color"
                  color={colors.text}
                  fallback="#000000"
                  isOverridden={overrides.text}
                  onChange={(color) => changeColor("text", color)}
                  onReset={() => resetColor("text")}
                />
              </Section>
              <Section title="Appearance">
                <div className="grid grid-cols-2 gap-1.5">
                  {numberField("opacity", <Blend className="h-3 w-3" />, "Opacity")}
                  {numberField("border-radius", <SquareRoundCorner className="h-3 w-3" />, "Corner radius")}
                </div>
                <ShadowField
                  inline={inlineStyles["box-shadow"]}
                  onChange={(value) => changeStyle("box-shadow", value)}
                />
              </Section>
              <Section title="Fill">
                <ColorRow
                  label="Fill"
                  color={colors.bg}
                  fallback="#ffffff"
                  isOverridden={overrides.bg}
                  onChange={(color) => changeColor("bg", color)}
                  onReset={() => resetColor("bg")}
                />
                <GradientField
                  // Reloads the draft when an undo or an agent write changes the saved value.
                  key={inlineStyles["background-image"] ?? ""}
                  inline={inlineStyles["background-image"]}
                  onChange={(value) => changeStyle("background-image", value)}
                />
              </Section>
              <PrototypeSection
                pageId={pageId}
                link={link}
                onChange={(target, options) => {
                  flushPending();
                  void commit((html) => setPageLink(html, nodeId, target, options));
                }}
              />
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5 border-t border-border px-2.5 pb-2.5 pt-2">
      <h3 className="font-medium text-foreground">{title}</h3>
      {children}
    </section>
  );
}

const BUTTON_CLASS =
  "flex h-7 w-full items-center justify-center gap-1.5 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50";

/**
 * The picked element's link to a component: what to do with the copy it is in,
 * or the way to make a component from it.
 */
function ComponentSection({
  projectId,
  node,
  source,
  onBeforeAction,
}: {
  projectId: string;
  node: SelectedNode;
  source: string;
  /** Saves a control's pending edit, so the action starts from it. */
  onBeforeAction: () => void;
}) {
  const { pageId, nodeId, isSvg } = node;
  const components = useEditorStore((state) => state.components);
  const pages = useEditorStore((state) => state.pages);
  const isVector = pages.find((page) => page.id === pageId)?.deviceType === "vector";
  // Every scan here is memoized: the panel re-renders while the user drags a color.
  const copy = useMemo(() => findCopy(source, nodeId), [source, nodeId]);
  const component = copy && components.find((candidate) => candidate.id.toLowerCase() === copy.componentId);
  const copyCount = useMemo(
    () =>
      copy ? copiesOnPages(pages).filter((candidate) => candidate.componentId === copy.componentId).length : 0,
    [pages, copy],
  );
  // A copy behind its component would push old values back, so it cannot apply.
  const canApply = useMemo(() => {
    if (!copy?.partKey || !component || copy.version < component.version) return false;
    const next = pushPart(component.html, copy.html, copy.partKey);
    return next !== null && next !== component.html;
  }, [component, copy]);
  const holdsCopies = useMemo(() => {
    const known = new Set(components.map((candidate) => candidate.id.toLowerCase()));
    return listCopies(getNodeHtml(source, nodeId) ?? "").some((candidate) => known.has(candidate.componentId));
  }, [components, source, nodeId]);
  /** Null while the name field is closed. */
  const [name, setName] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const trimmed = name?.trim() ?? "";
  const isValid = COMPONENT_NAME_FORMAT.test(trimmed);

  if (component) {
    const act = (action: (projectId: string) => void) => () => {
      onBeforeAction();
      action(projectId);
    };
    return (
      <Section title="Component">
        <div className="flex items-center gap-1.5 text-foreground">
          <Component className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{component.name}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {copyCount} {copyCount === 1 ? "copy" : "copies"}
          </span>
        </div>
        {component.codePath ? (
          <p className="truncate font-mono text-[11px] text-muted-foreground">{component.codePath}</p>
        ) : null}
        <button
          type="button"
          disabled={!canApply || isBusy}
          data-tip="Give every copy this element's text and style"
          onClick={async () => {
            onBeforeAction();
            setIsBusy(true);
            await applyPartToAllCopies(projectId);
            setIsBusy(false);
          }}
          className={BUTTON_CLASS}
        >
          Apply to all copies
        </button>
        <div className="grid grid-cols-2 gap-1.5">
          <button type="button" disabled={isBusy} onClick={act(resetCopy)} data-tip="Undo this copy's own changes" className={BUTTON_CLASS}>
            <RotateCcw className="h-3 w-3" />
            Reset
          </button>
          <button type="button" disabled={isBusy} onClick={act(detachSelectedCopy)} data-tip="Stop following the component" className={BUTTON_CLASS}>
            <Unlink className="h-3 w-3" />
            Detach
          </button>
        </div>
      </Section>
    );
  }

  if (isVector || isSvg || holdsCopies) return null;

  return (
    <Section title="Component">
      {name === null ? (
        <button type="button" onClick={() => setName("")} className={BUTTON_CLASS}>
          <Component className="h-3 w-3" />
          Create component
        </button>
      ) : (
        <>
          <div className={FIELD_CLASS}>
            <input
              autoFocus
              value={name}
              disabled={isBusy}
              maxLength={60}
              placeholder="Name, then Enter"
              aria-label="Component name"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={async (event) => {
                if (event.key === "Escape") {
                  // Stops here, or the canvas would also clear the pick.
                  event.stopPropagation();
                  setName(null);
                }
                if (event.key !== "Enter" || !isValid || isBusy) return;
                onBeforeAction();
                setIsBusy(true);
                await createComponent(projectId, trimmed);
                setIsBusy(false);
              }}
              className="min-w-0 flex-1 bg-transparent text-foreground focus:outline-none disabled:opacity-50"
            />
            {isBusy ? <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" /> : null}
          </div>
          {trimmed && !isValid ? (
            <p className="text-[11px] text-muted-foreground">
              Use letters, digits, spaces, or _ . / - and start with a letter or digit.
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

const FIELD_CLASS =
  "flex h-7 items-center gap-1.5 rounded-md bg-muted/60 px-2 focus-within:ring-1 focus-within:ring-ring";

const SELECT_CLASS = "min-w-0 flex-1 bg-transparent text-foreground focus:outline-none disabled:opacity-50";

const TRANSITION_LABELS: Record<PageTransition, string> = {
  instant: "Instant",
  dissolve: "Dissolve",
  "slide-left": "Slide left",
  "slide-right": "Slide right",
};

/**
 * The element's hotspot for the play view: the page a click opens, whether it
 * opens as an overlay, and the transition. It writes the same attributes as
 * the MCP link_element tool, through the same undoable edit as other changes.
 */
function PrototypeSection({
  pageId,
  link,
  onChange,
}: {
  pageId: string;
  link: PageLink | null;
  onChange: (target: string | null, options: PageLinkOptions) => void;
}) {
  const pages = useEditorStore((state) => state.pages);
  const targets = pages.filter((page) => page.id !== pageId && page.deviceType !== "vector");
  const target = link?.targetPageId ?? "";
  const isSpecial = target === BACK_TARGET || target === CLOSE_TARGET;
  const action = link?.action ?? "navigate";
  const transition = link?.transition ?? "instant";
  // Back and close take no options, and an overlay takes no transition.
  const save = (next: string, nextAction: PageAction, nextTransition: PageTransition) => {
    const special = next === BACK_TARGET || next === CLOSE_TARGET;
    onChange(next, {
      action: special ? "navigate" : nextAction,
      transition: special || nextAction === "overlay" ? "instant" : nextTransition,
    });
  };

  return (
    <Section title="Prototype">
      <label data-tip="The frame a click on this element opens in play" className={FIELD_CLASS}>
        <Link2 className="h-3 w-3 shrink-0 text-muted-foreground" />
        <select
          value={target}
          onChange={(event) => save(event.target.value, action, transition)}
          aria-label="Link target"
          className={SELECT_CLASS}
        >
          <option value="" disabled>
            Link to a frame
          </option>
          {targets.map((page) => (
            <option key={page.id} value={page.id}>
              {page.title}
            </option>
          ))}
          <option value={BACK_TARGET}>Back to previous screen</option>
          <option value={CLOSE_TARGET}>Close overlay</option>
          {link && !isSpecial && !targets.some((page) => page.id === target) ? (
            <option value={target} disabled>
              Deleted frame
            </option>
          ) : null}
        </select>
      </label>
      {link ? (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            <label className={FIELD_CLASS}>
              <select
                value={action}
                disabled={isSpecial}
                onChange={(event) => save(target, parsePageAction(event.target.value), transition)}
                aria-label="Link action"
                className={SELECT_CLASS}
              >
                <option value="navigate">Navigate</option>
                <option value="overlay">Overlay</option>
              </select>
            </label>
            <label className={FIELD_CLASS}>
              <select
                value={transition}
                disabled={isSpecial || action === "overlay"}
                onChange={(event) => save(target, action, parsePageTransition(event.target.value))}
                aria-label="Link transition"
                className={SELECT_CLASS}
              >
                {PAGE_TRANSITIONS.map((name) => (
                  <option key={name} value={name}>
                    {TRANSITION_LABELS[name]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            onClick={() => onChange(null, {})}
            className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-3 w-3" />
            Remove link
          </button>
        </>
      ) : null}
    </Section>
  );
}

/** A swatch, its hex value, and a reset when the color was set here. */
function ColorRow({
  label,
  color,
  fallback,
  isOverridden,
  onChange,
  onReset,
}: {
  label: string;
  color: string | null;
  fallback: string;
  isOverridden: boolean;
  onChange: (color: string) => void;
  onReset: () => void;
}) {
  return (
    <div className={FIELD_CLASS}>
      <label
        className="relative h-4 w-4 shrink-0 cursor-pointer overflow-hidden rounded-sm border border-border"
        style={{
          background:
            color ??
            "linear-gradient(to top right, transparent 45%, var(--destructive) 45% 55%, transparent 55%)",
        }}
      >
        <input
          type="color"
          value={color ?? fallback}
          onChange={(event) => onChange(event.target.value)}
          aria-label={`${label} color`}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
      <span className="min-w-0 flex-1 truncate font-mono text-foreground">
        {color?.toUpperCase().slice(1) ?? "None"}
      </span>
      {isOverridden ? (
        <button
          type="button"
          onClick={onReset}
          data-tip={`Remove the ${label.toLowerCase()} set here`}
          aria-label={`Reset ${label.toLowerCase()}`}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

type NumberStyleProperty = Exclude<
  NodeStyleProperty,
  "font-weight" | "box-shadow" | "background-image"
>;

/** Opacity reads and writes as a percent; everything else is px. */
const toDisplay = (property: NumberStyleProperty, value: number) =>
  String(Math.round((property === "opacity" ? value * 100 : value) * 100) / 100);

const toCss = (property: NumberStyleProperty, input: number) =>
  property === "opacity" ? String(Math.round(input) / 100) : `${input}px`;

const fieldTitle = (label: string, isInline: boolean) =>
  isInline
    ? `${label}, set here. Clear it to use the frame's own value.`
    : `${label}, from the frame. Change it to set it here.`;

/**
 * One number style. It shows the value set here, else the computed one, and
 * keeps its own draft only while focused, so an undo or an agent write shows up.
 */
function StyleField({
  prefix,
  label,
  property,
  inline,
  computed,
  onChange,
}: {
  prefix: ReactNode;
  label: string;
  property: NumberStyleProperty;
  inline: string | undefined;
  computed: number | undefined;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const isInline = inline !== undefined;
  const shown =
    draft ??
    (isInline
      ? toDisplay(property, Number.parseFloat(inline))
      : computed !== undefined
        ? toDisplay(property, computed)
        : "");

  return (
    <label data-tip={fieldTitle(label, isInline)} className={FIELD_CLASS}>
      <span
        className={`flex w-3 shrink-0 justify-center ${isInline ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"}`}
      >
        {prefix}
      </span>
      <input
        type="number"
        min={0}
        max={property === "opacity" ? 100 : undefined}
        step={1}
        inputMode="decimal"
        value={shown}
        aria-label={label}
        onFocus={() => setDraft(shown)}
        onBlur={() => setDraft(null)}
        onChange={(event) => {
          setDraft(event.target.value);
          const value = event.target.value.trim();
          if (value === "") {
            onChange("");
            return;
          }
          const css = toCss(property, Number(value));
          if (NODE_STYLE_PROPERTIES[property].test(css)) onChange(css);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        className="min-w-0 flex-1 bg-transparent font-mono text-foreground [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      {property === "opacity" ? <span className="text-muted-foreground">%</span> : null}
    </label>
  );
}

/** A preset shadow, or "Page" to keep whatever shadow the page's classes give it. */
function ShadowField({
  inline,
  onChange,
}: {
  inline: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <label data-tip={fieldTitle("Shadow", inline !== undefined)} className={FIELD_CLASS}>
      <Square
        className={`h-3 w-3 shrink-0 ${inline !== undefined ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"}`}
      />
      <select
        value={inline ?? ""}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Shadow"
        className="min-w-0 flex-1 bg-transparent text-foreground focus:outline-none"
      >
        <option value="">Frame shadow</option>
        {inline !== undefined && !Object.values<string>(SHADOW_PRESETS).includes(inline) ? (
          <option value={inline} disabled>
            Custom shadow
          </option>
        ) : null}
        {Object.entries(SHADOW_PRESETS).map(([name, value]) => (
          <option key={name} value={value}>
            {name === "None" ? "No shadow" : `${name} shadow`}
          </option>
        ))}
      </select>
    </label>
  );
}

const SWATCH_CLASS =
  "relative h-4 w-4 shrink-0 cursor-pointer overflow-hidden rounded-sm border border-border";

/**
 * A linear or radial gradient over the fill color, or "Page" to keep whatever
 * background image the page gives the element.
 */
function GradientField({
  inline,
  onChange,
}: {
  inline: string | undefined;
  onChange: (value: string) => void;
}) {
  const [gradient, setGradient] = useState(() => (inline ? parseGradient(inline) : null));
  const isCustom = inline !== undefined && gradient === null;
  const update = (next: Gradient | null) => {
    setGradient(next);
    onChange(next ? formatGradient(next) : "");
  };
  const stop = (key: "from" | "to", label: string) =>
    gradient ? (
      <label className={SWATCH_CLASS} style={{ background: gradient[key] }} data-tip={label}>
        <input
          type="color"
          value={gradient[key]}
          onChange={(event) => update({ ...gradient, [key]: event.target.value })}
          aria-label={label}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
      </label>
    ) : null;

  return (
    <div className={FIELD_CLASS}>
      <Palette
        className={`h-3 w-3 shrink-0 ${inline !== undefined ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"}`}
      />
      <select
        value={gradient?.kind ?? (isCustom ? "custom" : "")}
        data-tip={fieldTitle("Gradient", inline !== undefined)}
        onChange={(event) => {
          const kind = event.target.value;
          update(
            kind === "linear" || kind === "radial"
              ? { angle: 180, from: "#6366f1", to: "#ec4899", ...gradient, kind }
              : null,
          );
        }}
        aria-label="Gradient"
        className="min-w-0 flex-1 bg-transparent text-foreground focus:outline-none"
      >
        <option value="">Frame gradient</option>
        {isCustom ? (
          <option value="custom" disabled>
            Custom background
          </option>
        ) : null}
        <option value="linear">Linear</option>
        <option value="radial">Radial</option>
      </select>
      {stop("from", "Gradient start color")}
      {stop("to", "Gradient end color")}
      {gradient?.kind === "linear" ? (
        <input
          type="number"
          min={0}
          max={360}
          step={15}
          value={gradient.angle}
          aria-label="Gradient angle in degrees"
          data-tip="Angle in degrees"
          onChange={(event) => {
            const angle = Math.round(Number(event.target.value));
            if (Number.isFinite(angle) && angle >= 0 && angle <= 360) update({ ...gradient, angle });
          }}
          className="w-9 shrink-0 bg-transparent text-right font-mono text-foreground [appearance:textfield] focus:outline-none [&::-webkit-inner-spin-button]:appearance-none"
        />
      ) : null}
    </div>
  );
}

function WeightField({
  inline,
  computed,
  onChange,
}: {
  inline: string | undefined;
  computed: number | undefined;
  onChange: (value: string) => void;
}) {
  const shown = inline ?? (computed !== undefined ? String(computed) : "");
  return (
    <label data-tip={fieldTitle("Font weight", inline !== undefined)} className={FIELD_CLASS}>
      <span
        className={`w-3 shrink-0 text-center font-semibold ${inline !== undefined ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"}`}
      >
        B
      </span>
      <select
        value={FONT_WEIGHTS.includes(shown) ? shown : ""}
        onChange={(event) => onChange(event.target.value)}
        aria-label="Font weight"
        className="min-w-0 flex-1 bg-transparent font-mono text-foreground focus:outline-none"
      >
        <option value="">Frame</option>
        {FONT_WEIGHTS.map((weight) => (
          <option key={weight} value={weight}>
            {weight}
          </option>
        ))}
      </select>
    </label>
  );
}
