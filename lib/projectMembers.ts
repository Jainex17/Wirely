/** Rules for inviting people to a project. Pure, so the route stays thin. */

/** Invited people per project, joined or not. */
export const MAX_MEMBERS = 50;

const MAX_EMAIL_CHARS = 254;
const EMAIL_FORMAT = /^[^\s@<>"(),:;[\]\\]+@[^\s@<>"(),:;[\]\\]+\.[^\s@<>"(),:;[\]\\]+$/;

/** An email in the form invites are stored and compared in, or null when it is not one. */
export const parseInviteEmail = (value: unknown) => {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL_CHARS && EMAIL_FORMAT.test(email) ? email : null;
};

/** Someone on a project, as the owner's people list shows them. */
export interface ProjectMember {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  hasJoined: boolean;
}

/** What an editor hears when they try to delete what is not theirs to. */
export const OWNER_ONLY_DELETE = "Only the project's owner can delete this.";
export const NOT_YOUR_FRAME = "Only the project's owner can delete a frame someone else made.";
