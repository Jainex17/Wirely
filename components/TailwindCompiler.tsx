import "@/lib/tailwindFrame";

/**
 * Draws nothing. A page that shows frames renders it through next/dynamic, so
 * the server's HTML preloads the CSS compiler and it downloads beside the
 * page's own code. An import() alone starts only after that code has run.
 */
export default function TailwindCompiler() {
  return null;
}
