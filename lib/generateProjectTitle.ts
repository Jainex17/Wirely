/**
 * The model call that names a new project. In its own file so the projects
 * route can load the AI SDKs only after it has answered.
 */
import { generateText } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { getUserAiSettingsForGeneration } from "@/lib/db/queries/users";
import { logger } from "@/lib/logger";
import { resolveFastWireModelForStage, type WireModelName } from "@/lib/wireModels";
import { getKeyForWireModel, getLanguageModel } from "@/lib/wireProviderClient";

const TITLE_MODEL_NAME = "gemini-3.5-flash-lite";

/**
 * A broken server key fails identically on every project creation, so the full
 * stack is logged once per process rather than on each request.
 */
let loggedServerTitleKeyFailure = false;

const cleanTitle = (value: string) => {
  const normalized = value
    .replace(/["'`]/g, "")
    .replace(/[_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return "";
  return normalized.slice(0, 60).trim();
};

/**
 * Names a project from its opening prompt.
 *
 * Uses the model the user picked, on their own key, so a title costs them the
 * same as any other call and nothing to the maintainer. Tries their key, then the
 * server Google key. Null keeps the title derived from the prompt text.
 * A missing key is normal, not an error, so only a real failure is logged.
 */
// This runs after the project was created, but it still holds the function
// open, so a slow or rate-limited provider gets one try.
const titleCallLimits = () => ({ maxRetries: 0, abortSignal: AbortSignal.timeout(8_000) });

export const generateProjectTitle = async (
  prompt: string,
  { userId, modelName }: { userId: string; modelName: WireModelName | null },
): Promise<string | null> => {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) return null;

  const system =
    "You create concise project titles. Return only one plain text title, 2 to 6 words, no punctuation except apostrophes.";
  const titlePrompt = `Prompt:\n${trimmedPrompt}\n\nShort project title:`;

  const readTitle = (text: string | undefined) =>
    cleanTitle((text ?? "").split("\n")[0] ?? "");

  if (modelName) {
    try {
      const keys = await getUserAiSettingsForGeneration(userId);
      // A cheap model from the same provider: a title does not need the good one.
      const fastModel = resolveFastWireModelForStage(modelName);
      if (keys && getKeyForWireModel(fastModel, keys)) {
        const result = await generateText({
          model: getLanguageModel({ modelName: fastModel, ...keys }),
          system,
          prompt: titlePrompt,
          ...titleCallLimits(),
        });
        const title = readTitle(result.text);
        if (title) return title;
      }
    } catch (error) {
      logger.error("projects_title_generation_failed", { error });
    }
  }

  const googleApiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!googleApiKey) return null;

  try {
    const provider = createGoogleGenerativeAI({ apiKey: googleApiKey });
    const result = await generateText({
      model: provider(TITLE_MODEL_NAME),
      system,
      prompt: titlePrompt,
      ...titleCallLimits(),
    });

    return readTitle(result.text) || null;
  } catch (error) {
    if (!loggedServerTitleKeyFailure) {
      loggedServerTitleKeyFailure = true;
      logger.error("projects_title_generation_failed", {
        error,
        hint: "Server GOOGLE_GENERATIVE_AI_API_KEY is unusable. Titles fall back to the prompt text until it is fixed.",
      });
    }
    return null;
  }
};
