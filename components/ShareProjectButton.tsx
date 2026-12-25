"use client";

import { useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import ProjectPeople from "@/components/ProjectPeople";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";

type ShareState = { status: "loading" } | { status: "ready"; url: string | null };

/**
 * The owner's sharing: the people who can edit, and the review link, which lets
 * anyone signed in to Wirely who has it see every page and pin comments.
 */
export default function ShareProjectButton({ projectId }: { projectId: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const [share, setShare] = useState<ShareState>({ status: "loading" });
  const [isBusy, setIsBusy] = useState(false);

  const request = async (method: "GET" | "POST" | "DELETE") => {
    const response = await fetch(`/api/projects/${projectId}/share`, { method, cache: "no-store" });
    const payload = (await response.json().catch(() => null)) as
      | { url?: string | null; error?: string }
      | null;
    if (!response.ok) throw new Error(payload?.error || "Could not update the review link.");
    setShare({ status: "ready", url: payload?.url ?? null });
  };

  const run = async (method: "POST" | "DELETE") => {
    setIsBusy(true);
    try {
      await request(method);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the review link.");
    } finally {
      setIsBusy(false);
    }
  };

  const open = (nextOpen: boolean) => {
    setIsOpen(nextOpen);
    if (!nextOpen) return;
    setShare({ status: "loading" });
    request("GET").catch((error: unknown) => {
      setIsOpen(false);
      toast.error(error instanceof Error ? error.message : "Could not load the review link.");
    });
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Review link copied.");
    } catch {
      toast.error("Could not copy the link. Check clipboard permissions.");
    }
  };

  return (
    <>
      <Button type="button" size="sm" className="h-7 px-3 text-xs font-semibold" onClick={() => open(true)}>
        Share
      </Button>
      <Dialog open={isOpen} onOpenChange={open}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share this project</DialogTitle>
            <DialogDescription>
              Let teammates edit with you, or send a link to people who should only comment.
            </DialogDescription>
          </DialogHeader>
          <section className="min-w-0 space-y-2">
            <h3 className="text-sm font-medium text-foreground">Can edit</h3>
            <p className="text-xs text-muted-foreground">
              They and their agents can change every frame. Only you can delete the project or
              frames other people made.
            </p>
            {isOpen ? <ProjectPeople projectId={projectId} /> : null}
          </section>
          <section className="min-w-0 space-y-2 border-t border-border pt-4">
            <h3 className="text-sm font-medium text-foreground">Can comment</h3>
            <p className="text-xs text-muted-foreground">
              Anyone signed in to Wirely with this link can see every frame and leave comments.
              Your agent is told to leave their comments open until you resolve them, send them to
              it, or ask it to.
            </p>
          {share.status === "loading" ? (
            <div className="flex justify-center py-4">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : share.url ? (
            <div className="space-y-3">
              <div className="flex gap-2">
                <Input readOnly value={share.url} aria-label="Review link" onFocus={(event) => event.currentTarget.select()} />
                <Button type="button" onClick={() => void copy(share.url ?? "")}>
                  <Copy className="mr-1.5 h-4 w-4" />
                  Copy
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isBusy}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void run("DELETE")}
              >
                Turn off link
              </Button>
              <p className="text-xs text-muted-foreground">
                Turning the link off keeps the comments. Turning it on again makes a new link.
              </p>
            </div>
          ) : (
            <Button type="button" disabled={isBusy} onClick={() => void run("POST")}>
              {isBusy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              Create review link
            </Button>
          )}
          </section>
        </DialogContent>
      </Dialog>
    </>
  );
}
