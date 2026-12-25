"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ProjectChromeContext } from "@/components/ProjectChrome";
import { CommentCard, numberCommentsByPage } from "@/components/ReviewComments";
import { toast } from "@/components/ui/sonner";
import { buildListenPrompt } from "@/lib/agentFeedback";
import type { ProjectComment } from "@/lib/projectComments";
import { cn } from "@/lib/utils";
import { useEditorStore } from "@/store/useEditorStore";

/** Resolves, reopens, or deletes a comment as the project owner, then updates the store. */
export const updateProjectComment = async (
  projectId: string,
  comment: ProjectComment,
  change: { resolved: boolean } | "delete",
) => {
  const response = await fetch(`/api/projects/${projectId}/comments/${comment.id}`, {
    method: change === "delete" ? "DELETE" : "PATCH",
    headers: { "Content-Type": "application/json" },
    body: change === "delete" ? undefined : JSON.stringify(change),
  }).catch(() => null);
  if (!response?.ok) {
    toast.error("Could not update the comment.");
    return;
  }
  const { comments, setComments, activeCommentId, setActiveCommentId } =
    useEditorStore.getState();
  setComments(
    change === "delete"
      ? comments.filter((candidate) => candidate.id !== comment.id)
      : comments.map((candidate) =>
          candidate.id === comment.id
            ? {
                ...candidate,
                resolvedAt: change.resolved ? new Date().toISOString() : null,
                // Reopened, the agent that took it thinks it is done.
                agent: !change.resolved && candidate.agent === "delivered" ? null : candidate.agent,
              }
            : candidate,
        ),
  );
  if (activeCommentId === comment.id) setActiveCommentId(null);
  if (change !== "delete") toast.success(change.resolved ? "Comment resolved." : "Comment reopened.");
};

/** Copies the prompt that has the user's agent wait for what they send. */
export const copyListenPrompt = async (projectId: string) => {
  try {
    await navigator.clipboard.writeText(buildListenPrompt(`${window.location.origin}/wire/${projectId}`));
    toast.success("Prompt copied. Paste it into your agent.");
  } catch {
    toast.error("Could not copy the prompt.");
  }
};

/** Says a comment was sent, and how to get an agent to take it when none is listening. */
export const announceSent = (projectId: string) => {
  if (useEditorStore.getState().isAgentListening) {
    toast.success("Sent to your agent.");
    return;
  }
  toast.info("Sent. Your agent gets it once it waits for feedback.", {
    duration: 10_000,
    action: { label: "Copy prompt", onClick: () => void copyListenPrompt(projectId) },
  });
};

// Comments with a send in progress. The pin's card and the panel's both have
// the button, so the guard is on the comment and not on either.
const sending = new Set<string>();
// A double click's second press lands on the button the first one just changed.
const SEND_SETTLE_MS = 400;

/** Sends a comment to the owner's agent, or takes back one it has not taken. Does nothing while the last press runs. */
export const sendCommentToAgent = async (projectId: string, comment: ProjectComment, send: boolean) => {
  if (sending.has(comment.id)) return;
  sending.add(comment.id);
  try {
    const response = await fetch(`/api/projects/${projectId}/comments/${comment.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sendToAgent: send }),
    }).catch(() => null);
    // Too late to take back: the agent took it a moment ago.
    const isTaken = !send && response?.status === 409;
    if (!response?.ok && !isTaken) {
      const payload = (await response?.json().catch(() => null)) as { error?: string } | null;
      toast.error(payload?.error ?? "Could not send the comment.");
      return;
    }
    const { comments, setComments } = useEditorStore.getState();
    const agent = isTaken ? "delivered" : send ? "queued" : null;
    setComments(comments.map((candidate) => (candidate.id === comment.id ? { ...candidate, agent } : candidate)));
    if (isTaken) toast.info("Your agent already has this comment.");
    else if (send) announceSent(projectId);
  } finally {
    setTimeout(() => sending.delete(comment.id), SEND_SETTLE_MS);
  }
};

/** Whether an agent is waiting for the user's comments, and the way to start one. */
function AgentStatus({ projectId }: { projectId: string }) {
  const isListening = useEditorStore((state) => state.isAgentListening);
  const isWorking = useEditorStore((state) =>
    state.comments.some((comment) => comment.agent === "delivered" && comment.resolvedAt === null),
  );
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-sidebar-border px-3 text-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn("h-1.5 w-1.5 shrink-0 rounded-full", isListening ? "bg-emerald-500" : "bg-muted-foreground/40")}
      />
      <span className="min-w-0 flex-1 truncate">
        {isListening
          ? "Your agent is listening"
          : isWorking
            ? "With your agent"
            : "No agent is listening"}
      </span>
      {isListening ? null : (
        <button
          type="button"
          onClick={() => void copyListenPrompt(projectId)}
          data-tip="Copy a prompt that has your agent wait for your comments"
          className="shrink-0 rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-accent"
        >
          Copy prompt
        </button>
      )}
    </div>
  );
}

/**
 * Every comment on the project, grouped by page, shown in the right sidebar
 * while the comment tool is active, as Figma does. Clicking one pans the
 * canvas to its pin and opens it.
 */
export default function CommentsPanel({ projectId }: { projectId: string }) {
  const { comments, pages, activeCommentId, focusComment } = useEditorStore(
    useShallow((state) => ({
      comments: state.comments,
      pages: state.pages,
      activeCommentId: state.activeCommentId,
      focusComment: state.focusComment,
    })),
  );
  const chrome = use(ProjectChromeContext);
  const isOwner = chrome?.isOwner ?? false;
  const [showResolved, setShowResolved] = useState(false);
  const activeRowRef = useRef<HTMLLIElement | null>(null);

  const numbers = useMemo(() => numberCommentsByPage(comments), [comments]);
  const groups = pages
    .map((page) => ({
      page,
      comments: comments.filter(
        (comment) =>
          comment.pageId === page.id && (showResolved || comment.resolvedAt === null),
      ),
    }))
    .filter((group) => group.comments.length > 0);
  const openCount = comments.filter((comment) => comment.resolvedAt === null).length;

  // A pin opened on the canvas brings its row into view.
  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeCommentId]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-sidebar-border px-3 py-2">
        <p className="text-xs text-muted-foreground">
          {openCount} open {openCount === 1 ? "comment" : "comments"}
        </p>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => setShowResolved(event.target.checked)}
          />
          Show resolved
        </label>
      </div>
      {isOwner ? <AgentStatus projectId={projectId} /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {groups.length === 0 ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">
            No comments yet. Click a frame to leave one.
          </p>
        ) : (
          groups.map(({ page, comments: pageComments }) => (
            <section key={page.id} className="mb-3">
              <h3 className="truncate px-1 pb-1 text-[11px] font-semibold text-muted-foreground">
                {page.title}
              </h3>
              <ul className="space-y-1">
                {pageComments.map((comment) => (
                  <li
                    key={comment.id}
                    ref={comment.id === activeCommentId ? activeRowRef : undefined}
                    className={cn(
                      "cursor-pointer rounded-md p-2 hover:bg-accent/60",
                      comment.id === activeCommentId && "bg-accent",
                    )}
                    onClick={(event) => {
                      // The card's own buttons act on the comment without moving the canvas.
                      if ((event.target as Element).closest("button")) return;
                      focusComment(comment.id);
                    }}
                  >
                    <CommentCard
                      comment={comment}
                      number={numbers.get(comment.id) ?? 0}
                      canDelete={isOwner || comment.authorUserId === chrome?.currentUserId}
                      canResolve
                      onDelete={() => void updateProjectComment(projectId, comment, "delete")}
                      onToggleResolved={() =>
                        void updateProjectComment(projectId, comment, {
                          resolved: comment.resolvedAt === null,
                        })
                      }
                      onSendToAgent={
                        isOwner ? (send) => void sendCommentToAgent(projectId, comment, send) : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
