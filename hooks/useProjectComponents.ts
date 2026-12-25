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
  const componentsStamp = useEditorStore((state) => state.componentsStamp);
  const pages = useEditorStore((state) => state.pages);
  const [status, setStatus] = useState<ComponentsStatus>("loading");
  // Only the newest load's answer is used.
  const listVersionRef = useRef(0);
  const loadRef = useRef(() => {});
  /** The server's stamp of the list in the store. */
  const loadedStampRef = useRef<string | null>(null);

  useEffect(() => {
    useEditorStore.getState().setComponents([]);
    useEditorStore.getState().setComponentsStamp(null);
    loadedStampRef.current = null;
    let cancelled = false;
    const load = () => {
      if (document.visibilityState === "hidden") return;
      const version = ++listVersionRef.current;
      const before = useEditorStore.getState().components;
      void fetch(`/api/projects/${projectId}/components`, { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error(`status ${response.status}`);
          const payload = (await response.json()) as {
            components: ProjectComponent[];
            stamp: string;
            unavailable?: boolean;
          };
          if (cancelled || version !== listVersionRef.current) return;
          const state = useEditorStore.getState();
          // A component was made, changed, or deleted while this was out, so ask again.
          if (state.components !== before) return load();
          loadedStampRef.current = payload.stamp;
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

  // Agents create, change, and delete components while the editor is open. The
  // page poll says when, even when no page changed.
  useEffect(() => {
    if (componentsStamp !== null && componentsStamp !== loadedStampRef.current) loadRef.current();
  }, [componentsStamp]);

  return { status, copyCounts };
};
