import { after, NextResponse } from "next/server";
import { createProject, listProjectsForUser, replaceProjectTitle } from "@/lib/db/queries/projects";
import { getRequestSessionUser } from "@/lib/auth/session";
import { readJsonBodyWithLimit } from "@/lib/http/readJsonBodyWithLimit";
import { logger } from "@/lib/logger";
import { isWireModelName } from "@/lib/wireModels";

type CreateProjectRequestBody = {
  title?: string | null;
  prompt?: string | null;
  model?: string | null;
};

const TITLE_MAX_WORDS = 6;

/** Words that begin a new phrase, so a title may end just before one. */
const TITLE_PHRASE_STARTS = new Set([
  "with", "for", "and", "or", "that", "to", "in", "on", "of", "using",
  "featuring", "showing", "where", "plus", "including",
]);

/** Words not worth ending a title on. */
const TITLE_TRAILING_STOPWORDS = new Set([
  "a", "an", "the", "for", "with", "and", "or", "of", "in", "on", "to", "that",
]);

/**
 * Names a project from its prompt when no title model is available.
 *
 * Drops the instruction lead-in ("Design a ...") and refuses to end
 * mid-phrase, which is what produced "A pricing page for a note".
 */
export const fallbackTitleFromPrompt = (prompt: string) => {
  const cleaned = prompt
    .replace(/\s+/g, " ")
    // Keep hyphens and apostrophes: "note-taking" is one word, not two.
    .replace(/[^\w\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // "Design a pricing page" and "pricing page" should title the same.
    .replace(/^(?:please\s+)?(?:design|create|build|make|generate|draw)\s+(?:me\s+)?(?:a|an|the)?\s*/i, "")
    .replace(/^(?:a|an|the)(?:\s+|$)/i, "")
    .trim();
  if (!cleaned) return "Untitled Project";

  const all = cleaned.split(" ").filter(Boolean);
  const words = all.slice(0, TITLE_MAX_WORDS);

  // If the word that fell off the end does not start a new phrase, the cut
  // landed inside one ("... dashboard with a weekly | streak grid"). Walk back
  // past the dangling phrase so the title ends where a phrase ends.
  const nextWord = all[TITLE_MAX_WORDS]?.toLowerCase();
  if (nextWord && !TITLE_PHRASE_STARTS.has(nextWord)) {
    for (let i = words.length - 1; i > 0; i -= 1) {
      const word = words[i]!.toLowerCase();
      words.pop();
      if (TITLE_PHRASE_STARTS.has(word)) break;
    }
  }

  while (words.length > 0 && TITLE_TRAILING_STOPWORDS.has(words[words.length - 1]!.toLowerCase())) {
    words.pop();
  }
  if (words.length === 0) return "Untitled Project";

  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export async function GET() {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }

    const projects = await listProjectsForUser(sessionUser.id);
    return NextResponse.json({ projects });
  } catch (error) {
    logger.error("projects_list_failed", { error });
    return NextResponse.json({ error: "Failed to list projects." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const sessionUser = await getRequestSessionUser();
    if (!sessionUser) {
      return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
    }

    const parsed = await readJsonBodyWithLimit<CreateProjectRequestBody>(request);
    if (!parsed.ok) {
      return parsed.response;
    }

    const body = parsed.data;
    const prompt = typeof body.prompt === "string" ? body.prompt : "";
    const explicitTitle =
      typeof body.title === "string" && body.title.trim().length > 0
        ? body.title.trim()
        : null;
    const requestedModel =
      typeof body.model === "string" && isWireModelName(body.model)
        ? body.model
        : null;
    const title = explicitTitle ?? fallbackTitleFromPrompt(prompt);

    const created = await createProject(sessionUser.id, title);

    // The user is waiting to open the project, so the model names it after the
    // response. The open editor picks the new title up on its next poll.
    if (!explicitTitle && prompt.trim()) {
      after(async () => {
        try {
          const { generateProjectTitle } = await import("@/lib/generateProjectTitle");
          const generated = await generateProjectTitle(prompt, {
            userId: sessionUser.id,
            modelName: requestedModel,
          });
          if (generated) await replaceProjectTitle(created.project.id, title, generated);
        } catch (error) {
          logger.error("projects_title_update_failed", { error });
        }
      });
    }

    return NextResponse.json(
      {
        project: created.project,
        page: created.page,
      },
      { status: 201 },
    );
  } catch (error) {
    logger.error("projects_create_failed", { error });
    return NextResponse.json({ error: "Failed to create project." }, { status: 500 });
  }
}
