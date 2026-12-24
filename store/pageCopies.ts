import { listCopies, type PageCopy } from "@/lib/components";

let cache = new Map<string, { html: string; copies: PageCopy[] }>();

/**
 * Every component copy on the given pages. A page is scanned again only when
 * its HTML changed, since the folder and the inspector ask on every edit and
 * a project can hold a hundred large pages.
 */
export const copiesOnPages = (pages: ReadonlyArray<{ id: string; iframeHtml?: string }>) => {
  const next: typeof cache = new Map();
  for (const { id, iframeHtml: html = "" } of pages) {
    const cached = cache.get(id);
    next.set(id, cached?.html === html ? cached : { html, copies: listCopies(html) });
  }
  cache = next;
  return [...next.values()].flatMap((entry) => entry.copies);
};
