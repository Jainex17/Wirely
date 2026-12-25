"use client";

/**
 * The project-wide controls, laid out the way Figma does it: the way home and
 * the project title head the left panel, and Play, Tokens, and Share head the
 * right one, so the canvas runs the full height. They read the project from
 * the context ProjectEditor provides.
 */

import { ArrowLeft, Play } from "lucide-react";
import Link from "next/link";
import { createContext, type ReactNode, use, useRef, useState } from "react";
import ImportDialog from "@/components/ImportDialog";
import NewFrameMenu from "@/components/NewFrameMenu";
import ShareProjectButton from "@/components/ShareProjectButton";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { useEditorStore } from "@/store/useEditorStore";
import { parseProjectTitle, PROJECT_TITLE_MAX_CHARS, saveProjectTitle } from "@/lib/projectTitle";

export const ProjectChromeContext = createContext<{
  projectId: string;
  projectTitle: string;
  setProjectTitle: (title: string) => void;
  /** False for someone the owner invited, who cannot share, rename, or delete the project. */
  isOwner: boolean;
  currentUserId: string;
} | null>(null);

/** Whether the person in the editor owns the project. */
export const useIsProjectOwner = () => use(ProjectChromeContext)?.isOwner ?? false;

function useProjectChrome() {
  const chrome = use(ProjectChromeContext);
  if (!chrome) throw new Error("ProjectChrome needs a ProjectChromeContext provider.");
  return chrome;
}

function BackLink() {
  return (
    <Link
      href="/projects"
      aria-label="Back to projects"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" />
    </Link>
  );
}

/**
 * The project name, renamed in place by a double-click. The name is what the
 * user says to an agent, which finds the project by it with list_projects.
 */
function ProjectTitle({ className }: { className: string }) {
  const { projectId, projectTitle, setProjectTitle, isOwner } = useProjectChrome();
  const [draft, setDraft] = useState<string | null>(null);
  // Escape closes the field, and a browser that fires blur on the removed
  // field must not save the name the user just cancelled.
  const isCancellingRef = useRef(false);

  const commit = async () => {
    if (draft === null || isCancellingRef.current) return;
    const title = parseProjectTitle(draft);
    setDraft(null);
    if (!title || title === projectTitle) return;
    const previous = projectTitle;
    setProjectTitle(title);
    // Counted as a save, so a poll that overlaps it cannot bring back the old name.
    const { beginSaving, endSaving } = useEditorStore.getState();
    beginSaving();
    try {
      setProjectTitle(await saveProjectTitle(projectId, title));
    } catch (error) {
      setProjectTitle(previous);
      toast.error(error instanceof Error ? error.message : "Could not rename the project.");
    } finally {
      endSaving();
    }
  };

  if (draft !== null) {
    return (
      <input
        autoFocus
        value={draft}
        aria-label="Project name"
        maxLength={PROJECT_TITLE_MAX_CHARS}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          // The canvas also listens for keys; the field keeps its own.
          event.stopPropagation();
          if (event.key === "Enter") void commit();
          if (event.key === "Escape") {
            isCancellingRef.current = true;
            setDraft(null);
          }
        }}
        className={cn(
          className,
          "h-7 rounded-md border border-primary/50 bg-background px-1.5 outline-none",
        )}
      />
    );
  }

  return (
    <h1
      title={isOwner ? "Double-click to rename" : undefined}
      onDoubleClick={() => {
        if (!isOwner) return;
        isCancellingRef.current = false;
        setDraft(projectTitle);
      }}
      className={cn(className, "cursor-default truncate px-1.5")}
    >
      {projectTitle}
    </h1>
  );
}

/** The top of the left panel. `end` holds the panel's collapse toggle. */
export function ProjectHeader({ end }: { end: ReactNode }) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-1.5">
      <BackLink />
      <ProjectTitle className="min-w-0 flex-1 text-[13px] font-semibold text-foreground" />
      {end}
    </div>
  );
}

/** The collapsed left panel: the same header, floating over the canvas corner. */
export function FloatingProjectHeader({ end }: { end: ReactNode }) {
  return (
    <div className="absolute left-3 top-3 z-30 flex items-center gap-1 rounded-lg border border-sidebar-border bg-sidebar p-1 shadow-lg">
      <BackLink />
      <ProjectTitle className="max-w-40 text-xs font-semibold text-foreground" />
      {end}
    </div>
  );
}

/** New, Import, Play, and Share. Share is the one filled button, as in Figma. */
export function ProjectActions() {
  const { projectId, isOwner } = useProjectChrome();
  return (
    <div className="flex items-center gap-1">
      <NewFrameMenu projectId={projectId} />
      <ImportDialog projectId={projectId} />
      <Link
        href={`/wire/${projectId}/prototype`}
        aria-label="Play"
        data-tip="Play"
        data-tip-detail="Click through the frames"
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
      >
        <Play className="h-4 w-4" />
      </Link>
      {isOwner ? (
        <ShareProjectButton projectId={projectId} />
      ) : (
        <span className="px-2 text-xs text-muted-foreground" data-tip="The owner shared this project with you">
          Shared
        </span>
      )}
    </div>
  );
}

/**
 * The top row of the right panel: its collapse toggle and an optional status
 * on the left, the project actions on the right.
 */
export function ProjectActionsBar({ toggle, status }: { toggle: ReactNode; status?: ReactNode }) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-3">
      {toggle}
      {status}
      <div className="ml-auto">
        <ProjectActions />
      </div>
    </div>
  );
}

/** The collapsed right panel: zoom, the actions, and the way back, floating over the canvas corner. */
export function FloatingProjectActions({ toggle, zoom, status }: { toggle: ReactNode; zoom: ReactNode; status?: ReactNode }) {
  return (
    <div className="absolute right-3 top-3 z-30 flex items-center gap-1 rounded-lg border border-sidebar-border bg-sidebar p-1 shadow-lg">
      {status}
      {zoom}
      <ProjectActions />
      {toggle}
    </div>
  );
}
