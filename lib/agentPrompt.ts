/**
 * The prompt behind the page frame's "Copy for agent" button. A user pastes it
 * into a coding agent working in their own codebase, so it asks for the screen
 * rebuilt in that project's stack rather than the mock pasted in verbatim. The
 * HTML itself stays behind a signed link, so the prompt stays short.
 */
import { PAGE_DEVICE_WIDTHS } from "@/lib/canvasScene";
import type { PageDeviceType } from "@/lib/types";

/**
 * Stored page HTML can carry markup that only means something inside Wirely:
 * the sandbox CSP meta tag (MCP writes store sanitized HTML), the stock image
 * attribution meta tag, and data-wirely-* attributes on stock images. The
 * reporter and cursor scripts never reach stored HTML, since PageRenderer adds
 * them to the srcdoc string only, so there is nothing of theirs to strip.
 */
export const stripWirelyArtifacts = (html: string) =>
  html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']content-security-policy["'][^>]*>\s*/gi, "")
    .replace(/<meta\b[^>]*name\s*=\s*["']wirely-[^"']*["'][^>]*>\s*/gi, "")
    .replace(/\sdata-wirely-[a-z0-9-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "")
    .trim();

export const buildAgentPrompt = ({
  title,
  deviceType,
  shareUrl,
  expiresAt,
}: {
  title: string;
  deviceType: PageDeviceType;
  shareUrl: string;
  expiresAt: number;
}) =>
  deviceType === "vector"
    ? [
        "Add this vector artwork to the current project.",
        "",
        "- Fetch the page from the link below and take the <svg> element out of it.",
        "- Store it the way the project already keeps icons and images, as a file or a component.",
        "- Drop data-wirely-* attributes and keep every path, gradient, and viewBox as it is.",
        "",
        `Artwork: ${title}`,
        `Reference: ${shareUrl}`,
        `The link is read-only and expires on ${new Date(expiresAt).toISOString().slice(0, 10)}.`,
      ].join("\n")
    : [
        "Implement this screen in the current project.",
        "",
        "- Fetch the reference HTML from the link below. It is a mock to match, not code to paste.",
        "- Use the project's existing framework, components, styling system, and conventions.",
        "- Match its layout, spacing, type scale, colors, and copy.",
        "- Treat images as placeholders to swap for real assets.",
        "- Ask before adding any dependency.",
        "",
        `Screen: ${title}`,
        deviceType === "graphic"
          ? "Size: fixed. The reference sets it on html and body in its first <style>"
          : `Device: ${deviceType}, designed at ${PAGE_DEVICE_WIDTHS[deviceType]}px wide`,
        `Reference HTML: ${shareUrl}`,
        `The link is read-only and expires on ${new Date(expiresAt).toISOString().slice(0, 10)}.`,
      ].join("\n");

/** The title a project gets when nothing names it. A prompt built on it reads as noise. */
const UNNAMED_PROJECT_TITLE = "untitled project";

/**
 * The prompt an empty project offers to copy: ask the agent for three
 * directions and point it at this project by its editor URL, which the MCP
 * server already reads as "use this project".
 */
export const buildFirstPagesPrompt = ({
  projectTitle,
  projectUrl,
}: {
  projectTitle: string;
  projectUrl: string;
}) => {
  const title = projectTitle.trim();
  const subject = !title || title.toLowerCase() === UNNAMED_PROJECT_TITLE ? "this project" : title;
  return `Design three different layouts for ${subject} in Wirely, as pages in the project at ${projectUrl}`;
};
