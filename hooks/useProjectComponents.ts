import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectComponent } from "@/lib/components";
import { logger } from "@/lib/logger";
import { copiesOnPages } from "@/store/pageCopies";
import { useEditorStore } from "@/store/useEditorStore";

export type ComponentsStatus = "loading" | "ready" | "unavailable" | "failed";

/**
 * Keeps the store's component list current while the editor is open, and says
 * how the last load went. Called from a part of the editor that is always
 * mounted: without the list the canvas cannot tell a copy from plain markup.
 */
export const useProjectComponents = (projectId: string) => {
  const components = useEditorStore((state) => state.components);
  const pages = useEditorStore((state) => state.pages);
  const [status, setStatus] = useState<ComponentsStatus>("loading");
  // Only the newest load's answer is used.
  const listVersionRef = useRef(0);
  const loadRef = useRef(() => {});
  /** References that already had their load, so one that stays unknown is not asked for again. */
  const askedRef = useRef(new Set<string>());

  useEffect(() => {
    useEditorStore.getState().setComponents([]);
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

  const copies = useMemo(() => copiesOnPages(pages), [pages]);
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

  return { status, copyCounts };
};
