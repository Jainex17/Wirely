import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSessionUser, getVerifiedEmails } from "@/lib/auth/session";
import { isMissingRelationError } from "@/lib/db/missingRelation";
import { type AcceptInviteResult, acceptInvite } from "@/lib/db/queries/members";
import { isUuid } from "@/lib/projectComments";

export const metadata: Metadata = {
  title: "Invite | Wirely",
  robots: { index: false, follow: false },
};

interface InvitePageProps {
  params: Promise<{ inviteId: string }>;
}

const accept = async (inviteId: string, userId: string): Promise<AcceptInviteResult> => {
  try {
    return await acceptInvite(inviteId, userId, getVerifiedEmails);
  } catch (error) {
    if (isMissingRelationError(error)) return { ok: false, reason: "not_found" };
    throw error;
  }
};

/**
 * Where an invite link lands. The right person goes straight into the project.
 * Anyone else learns nothing about it, not even its name or who was invited.
 */
export default async function InvitePage({ params }: InvitePageProps) {
  const { inviteId } = await params;
  const user = await getServerSessionUser();
  if (!user) redirect(`/login?next=/invite/${encodeURIComponent(inviteId)}`);

  const result: AcceptInviteResult = isUuid(inviteId)
    ? await accept(inviteId, user.id)
    : { ok: false, reason: "not_found" };
  if (result.ok) redirect(`/wire/${result.projectId}`);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6">
        <h1 className="text-base font-semibold text-foreground">
          {result.reason === "wrong_email" ? "This invite is for another email" : "This invite no longer works"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {result.reason === "wrong_email"
            ? `You are signed in${user.email ? ` as ${user.email}` : ""}. Add the email the invite was sent to in your account and verify it, or sign in with the account that has it.`
            : "It was taken back, or the project is gone. Ask the person who sent it for a new one."}
        </p>
        <Link href="/projects" className="mt-4 inline-block text-sm font-medium text-primary hover:underline">
          Go to your projects
        </Link>
      </div>
    </main>
  );
}
