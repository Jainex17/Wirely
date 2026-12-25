"use client";

import { Link2, Loader2, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import type { ProjectMember } from "@/lib/projectMembers";

const readJson = async (response: Response) =>
  (await response.json().catch(() => null)) as { id?: string; members?: ProjectMember[]; error?: string } | null;

/**
 * The people the owner lets edit the project. Wirely sends no email, so each
 * invite is a link the owner passes on. It only works for the email it names.
 */
export default function ProjectPeople({ projectId }: { projectId: string }) {
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [isInviting, setIsInviting] = useState(false);
  const url = `/api/projects/${projectId}/members`;

  useEffect(() => {
    let isCurrent = true;
    void (async () => {
      const response = await fetch(url, { cache: "no-store" }).catch(() => null);
      const payload = response && (await readJson(response));
      if (!isCurrent) return;
      if (response?.ok && payload?.members) setMembers(payload.members);
      else setLoadError(payload?.error ?? "Could not load people.");
    })();
    return () => {
      isCurrent = false;
    };
  }, [url]);

  const copyLink = async (id: string, message: string) => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/invite/${id}`);
      toast.success(message);
    } catch {
      toast.error("Could not copy the link. Use Copy link next to their email.");
    }
  };

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || isInviting) return;
    setIsInviting(true);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const payload = await readJson(response);
      const id = payload?.id;
      if (!response.ok || !id) throw new Error(payload?.error || "Could not invite them.");
      const invited = email.trim().toLowerCase();
      setMembers((current) =>
        current?.some((member) => member.id === id)
          ? current
          : [...(current ?? []), { id, email: invited, name: null, avatarUrl: null, hasJoined: false }],
      );
      setEmail("");
      await copyLink(id, `Invite link copied. Send it to ${invited}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not invite them.");
    } finally {
      setIsInviting(false);
    }
  };

  const remove = async (member: ProjectMember) => {
    if (member.hasJoined && !window.confirm(`Remove ${member.name ?? member.email}? They lose access right away.`)) return;
    const response = await fetch(`${url}/${member.id}`, { method: "DELETE" }).catch(() => null);
    if (!response?.ok) {
      toast.error("Could not remove them. Try again.");
      return;
    }
    setMembers((current) => current?.filter((candidate) => candidate.id !== member.id) ?? null);
  };

  if (loadError) return <p className="text-xs text-muted-foreground">{loadError}</p>;
  return (
    <div className="space-y-2">
      <form onSubmit={(event) => void invite(event)} className="flex gap-2">
        <Input
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="teammate@company.com"
          aria-label="Email to invite"
        />
        <Button type="submit" disabled={!email.trim() || isInviting}>
          {isInviting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
          Invite
        </Button>
      </form>
      {members && members.length > 0 ? (
        <ul className="max-h-48 space-y-1 overflow-y-auto">
          {members.map((member) => (
            <li key={member.id} className="flex h-9 items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate text-foreground" title={member.email}>
                {member.name ?? member.email}
              </span>
              {member.hasJoined ? (
                <span className="text-xs text-muted-foreground">Can edit</span>
              ) : (
                <button
                  type="button"
                  onClick={() => void copyLink(member.id, "Invite link copied.")}
                  className="flex items-center gap-1 rounded px-1.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
                >
                  <Link2 className="h-3.5 w-3.5" />
                  Copy link
                </button>
              )}
              <button
                type="button"
                onClick={() => void remove(member)}
                aria-label={member.hasJoined ? `Remove ${member.email}` : `Take back the invite to ${member.email}`}
                className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
