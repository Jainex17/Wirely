import { and, asc, count, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getProjectForUser } from "@/lib/db/queries/access";
import { projectMembers, projects, users } from "@/lib/db/schema";
import { MAX_MEMBERS } from "@/lib/projectMembers";

const violatesUnique = (error: unknown) => {
  const candidate = error as { code?: string; cause?: { code?: string } } | null;
  return candidate?.code === "23505" || candidate?.cause?.code === "23505";
};

/** Everyone the owner invited, oldest first. Callers check that the reader is the owner. */
export const listProjectMembers = async (projectId: string) => {
  const rows = await getDb()
    .select({
      id: projectMembers.id,
      email: projectMembers.email,
      userId: projectMembers.userId,
      name: users.name,
      avatarUrl: users.avatarUrl,
    })
    .from(projectMembers)
    .leftJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, projectId))
    .orderBy(asc(projectMembers.createdAt));
  return rows.map(({ userId, ...row }) => ({ ...row, hasJoined: userId !== null }));
};

/** Invites an email. The same email again returns its first invite. Null when the project is full. */
export const inviteProjectMember = async (projectId: string, email: string) =>
  getDb().transaction(async (tx) => {
    // Holds other invites off, so two at once cannot both take the last place.
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
    const isInvite = and(eq(projectMembers.projectId, projectId), eq(projectMembers.email, email));
    const [existing] = await tx.select({ id: projectMembers.id }).from(projectMembers).where(isInvite);
    if (existing) return existing;
    const [{ total }] = await tx
      .select({ total: count() })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, projectId));
    if (total >= MAX_MEMBERS) return null;
    const [created] = await tx.insert(projectMembers).values({ projectId, email }).returning({ id: projectMembers.id });
    return created;
  });

/** Takes someone off the project, or takes an invite back. */
export const removeProjectMember = async (projectId: string, memberId: string) => {
  const removed = await getDb()
    .delete(projectMembers)
    .where(and(eq(projectMembers.id, memberId), eq(projectMembers.projectId, projectId)))
    .returning({ id: projectMembers.id });
  return removed.length > 0;
};

export const leaveProject = async (projectId: string, userId: string) => {
  const left = await getDb()
    .delete(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)))
    .returning({ id: projectMembers.id });
  return left.length > 0;
};

export type AcceptInviteResult =
  | { ok: true; projectId: string }
  /** Gone, taken back, or for an email this person has not proven is theirs. Told apart only by `reason`. */
  | { ok: false; reason: "not_found" | "wrong_email" };

/**
 * Lets a person in when one of their verified emails is the one invited.
 * `readVerifiedEmails` asks Clerk, so it runs only for an invite that exists
 * and is not already theirs. The emails in `users` are never checked for this:
 * they are copied once and nothing says they were verified.
 */
export const acceptInvite = async (
  inviteId: string,
  userId: string,
  readVerifiedEmails: () => Promise<string[]>,
): Promise<AcceptInviteResult> => {
  const db = getDb();
  const [invite] = await db
    .select({
      projectId: projectMembers.projectId,
      email: projectMembers.email,
      userId: projectMembers.userId,
      ownerUserId: projects.userId,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(and(eq(projectMembers.id, inviteId), eq(projects.status, "active")));
  if (!invite) return { ok: false, reason: "not_found" };
  const { projectId } = invite;
  // The owner opening the link they copied goes to the project and uses nothing up.
  if (invite.userId === userId || invite.ownerUserId === userId) return { ok: true, projectId };
  if (invite.userId !== null || !(await readVerifiedEmails()).includes(invite.email)) {
    return { ok: false, reason: "wrong_email" };
  }

  try {
    // Only while the invite still stands, so one taken back a moment ago lets nobody in.
    const accepted = await db
      .update(projectMembers)
      .set({ userId })
      .where(and(eq(projectMembers.id, inviteId), isNull(projectMembers.userId)))
      .returning({ id: projectMembers.id });
    // The same person opening the link twice at once has joined by now.
    const hasJoined = accepted.length > 0 || (await getProjectForUser(projectId, userId)) !== null;
    return hasJoined ? { ok: true, projectId } : { ok: false, reason: "not_found" };
  } catch (error) {
    // Already in through an invite to another of their addresses.
    if (violatesUnique(error)) return { ok: true, projectId };
    throw error;
  }
};
