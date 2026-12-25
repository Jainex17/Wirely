import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { unstable_doesMiddlewareMatch as doesProxyMatch } from "next/experimental/testing/server";

import { config } from "../proxy";

const runsProxy = (url: string) => doesProxyMatch({ config, nextConfig: {}, url });

const PUBLIC_URLS = [
  "/",
  "/blog",
  "/blog/build-check",
  "/docs",
  "/docs/self-host",
  "/changelog",
  "/privacy",
  "/terms",
  "/llms.txt",
  "/robots.txt",
  "/sitemap.xml",
  "/opengraph-image",
  "/api/tailwind-sources",
  "/api/mcp",
  "/api/mcp/oauth/token",
  "/api/mcp/oauth/register",
  "/api/assets/123",
  "/api/assets/upload",
  "/api/capture",
  "/api/capture/script",
  "/api/share/pages/123",
  "/.well-known/oauth-authorization-server",
];

const CLERK_URLS = [
  "/login",
  "/sign-up",
  "/me",
  "/projects",
  "/setting",
  "/wire/123",
  "/wire/123/prototype",
  "/share/token",
  "/invite/123",
  "/mcp/authorize",
  "/api/mcp/oauth/authorize",
  "/api/projects",
  "/api/projects/123/pages",
  "/api/projects/123/assets",
  "/api/projects/123/share",
  "/api/share/projects/token/comments",
  "/api/profile/ai-settings",
  "/api/wire/123",
  // Names that only start like an excluded one.
  "/documents",
  "/api/assets-report",
];

/** Every route and page file under app/, with the URL it answers. */
const routeFiles = (directory: string): Array<{ file: string; url: string }> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith("@") ? [] : routeFiles(file);
    if (entry.name !== "route.ts" && entry.name !== "page.tsx") return [];
    const segments = path
      .relative("app", directory)
      .split(path.sep)
      .filter((segment) => segment && !segment.startsWith("("))
      .map((segment) => (segment.startsWith("[") ? "123" : segment));
    return [{ file, url: `/${segments.join("/")}` }];
  });

describe("proxy matcher", () => {
  it("skips public pages and routes that check their own token", () => {
    for (const url of PUBLIC_URLS) expect([url, runsProxy(url)]).toEqual([url, false]);
  });

  it("runs on every page and route that needs a session", () => {
    for (const url of CLERK_URLS) expect([url, runsProxy(url)]).toEqual([url, true]);
  });

  // Clerk's auth() throws on a request the proxy skipped.
  it("runs on every route file that reads the session", () => {
    const readers = routeFiles("app").filter(({ file }) =>
      /get(Request|Server)SessionUser|loadSettingsProps/.test(readFileSync(file, "utf8")),
    );
    expect(readers.length).toBeGreaterThan(25);
    for (const { file, url } of readers) expect([file, runsProxy(url)]).toEqual([file, true]);
  });

});
