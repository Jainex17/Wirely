"use client";

import { useState } from "react";
import { ChevronDown, Component, Trash2 } from "lucide-react";
import { useIsProjectOwner } from "@/components/ProjectChrome";
import { toast } from "@/components/ui/sonner";
import type { ComponentsStatus } from "@/hooks/useProjectComponents";
import type { ProjectComponent } from "@/lib/components";
import { cn } from "@/lib/utils";
import { insertComponent } from "@/store/pageEdits";
import { useEditorStore } from "@/store/useEditorStore";

/**
 * The project's linked components, as a folder in the pages panel. The user
 * makes one from a picked element or asks their agent to. Clicking one inserts
 * a copy.
 */
export default function ComponentsFolder({
  projectId,
  status,
  copyCounts,
}: {
  projectId: string;
  status: ComponentsStatus;
  copyCounts: ReadonlyMap<string, number>;
}) {
  const components = useEditorStore((state) => state.components);
  const isOwner = useIsProjectOwner();
  const [isOpen, setIsOpen] = useState(true);

  const remove = async (component: ProjectComponent) => {
    if (!window.confirm(`Delete ${component.name}? Its copies stay on frames as plain elements.`)) return;
    const response = await fetch(`/api/projects/${projectId}/components/${component.id}`, {
      method: "DELETE",
    }).catch(() => null);
    // Gone already, deleted by an agent, is what the user asked for.
    if (!response?.ok && response?.status !== 404) {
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
                {isOwner ? (
                  <button
                    type="button"
                    onClick={() => void remove(component)}
                    aria-label={`Delete ${component.name}`}
                    data-tip="Delete"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
