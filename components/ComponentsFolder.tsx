"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Component, Trash2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { listCopies, type ProjectComponent } from "@/lib/components";
import { logger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { insertComponent } from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

// Module state, so collapsing the panel keeps the list and another project drops it.
let loadedProjectId: string | null = null;

/**
 * The project's linked components, as a folder in the pages panel. The user
 * makes one from a picked element or asks their agent to. Clicking one inserts
 * a copy.
 */
export default function ComponentsFolder({ projectId }: { projectId: string }) {
  const components = useEditorStore((state) => state.components);
  const pages = useEditorStore((state) => state.pages);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "failed">("loading");
  const [isOpen, setIsOpen] = useState(true);
  // Only the newest load's answer is used.
  const listVersionRef = useRef(0);
  const loadRef = useRef(() => {});
  /** References that already had their load, so one that stays unknown is not asked for again. */
  const askedRef = useRef(new Set<string>());

  useEffect(() => {
    if (loadedProjectId !== projectId) {
      loadedProjectId = projectId;
      useEditorStore.getState().setComponents([]);
    }
    let cancelled = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      const version = ++listVersionRef.current;
      const before = useEditorStore.getState().components;
      void fetch(`/api/projects/${projectId}/components`, { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error(`status ${response.status}`);
          const payload = (await response.json()) as { components: ProjectComponent[]; unavailable?: boolean };
          if (cancelled || version !== listVersionRef.current) return;
          const state = useEditorStore.getState();
          // A component was made, changed, or deleted while this was out, so ask again.
          if (state.components !== before) return load();
          state.setComponents(payload.components);
          setStatus(payload.unavailable ? "unavailable" : "ready");
        })
        .catch((error: unknown) => {
          logger.error("components_list_failed", { projectId, error });
          if (!cancelled) setStatus((current) => (current === "loading" ? "failed" : current));
        });
    };
    loadRef.current = load;
    load();
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [projectId]);

  const copies = useMemo(() => pages.flatMap((page) => listCopies(page.iframeHtml ?? "")), [pages]);
  const copyCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const copy of copies) counts.set(copy.componentId, (counts.get(copy.componentId) ?? 0) + 1);
    return counts;
  }, [copies]);

  // Agents create and change components while the editor is open, and a page
  // that mentions one the list does not have is the sign.
  useEffect(() => {
    if (status !== "ready") return;
    const versions = new Map(components.map((component) => [component.id.toLowerCase(), component.version]));
    const unknown = copies
      .filter((copy) => copy.version > (versions.get(copy.componentId) ?? 0))
      .map((copy) => `${copy.componentId}:${copy.version}`)
      .filter((reference) => !askedRef.current.has(reference));
    if (unknown.length === 0) return;
    for (const reference of unknown) askedRef.current.add(reference);
    loadRef.current();
  }, [components, copies, status]);

  const remove = async (component: ProjectComponent) => {
    if (!window.confirm(`Delete ${component.name}? Its copies stay on frames as plain elements.`)) return;
    const response = await fetch(`/api/projects/${projectId}/components/${component.id}`, {
      method: "DELETE",
    }).catch(() => null);
    if (!response?.ok) {
      toast.error("Could not delete the component. Try again.");
      return;
    }
    const state = useEditorStore.getState();
    state.setComponents(state.components.filter((candidate) => candidate.id !== component.id));
  };

  return (
    <div className="shrink-0 border-t border-sidebar-border">
      <div className="flex h-8 items-center gap-1.5 pl-3 pr-1.5">
        <button
          type="button"
          onClick={() => setIsOpen((open) => !open)}
          aria-expanded={isOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-semibold text-foreground"
        >
          <ChevronDown
            className={cn("h-3 w-3 text-muted-foreground transition-transform", !isOpen && "-rotate-90")}
          />
          Components
          <span className="font-normal tabular-nums text-muted-foreground">{components.length || ""}</span>
        </button>
      </div>
      {isOpen ? (
        <div className="max-h-48 overflow-y-auto pb-2">
          {status === "unavailable" ? (
            <p className="px-4 text-[11px] text-muted-foreground">
              Components are not set up on this server yet.
            </p>
          ) : status === "failed" ? (
            <p className="px-4 text-[11px] text-muted-foreground">Could not load components.</p>
          ) : status === "ready" && components.length === 0 ? (
            <p className="px-4 text-[11px] leading-relaxed text-muted-foreground">
              Pick an element and choose Create component in Design, or ask your agent.
            </p>
          ) : (
            components.map((component) => (
              <div
                key={component.id}
                className="group ml-1.5 mr-1 flex h-8 items-center gap-2 rounded-md pl-[26px] pr-2 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
              >
                <button
                  type="button"
                  onClick={() => insertComponent(projectId, component)}
                  data-tip="Insert a copy"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <Component className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{component.name}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-[10px]">
                    {copyCounts.get(component.id.toLowerCase()) ?? 0}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void remove(component)}
                  aria-label={`Delete ${component.name}`}
                  data-tip="Delete"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
