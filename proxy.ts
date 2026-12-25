import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { authPageReturnPath } from "@/lib/auth/loginRedirect";

const isProtectedRoute = createRouteMatcher([
  "/projects(.*)",
  "/wire(.*)",
  "/setting(.*)",
  // Review links and invites are for signed-in users only.
  "/share(.*)",
  "/invite(.*)",
  // The OAuth consent screen is for the signed-in account being connected.
  "/mcp(.*)",
]);

const isAuthPage = createRouteMatcher(["/login", "/sign-up"]);

export default clerkMiddleware(
  async (auth, request) => {
    if (isProtectedRoute(request)) {
      await auth.protect();
    }
    // Checked here so both pages stay static files.
    if (isAuthPage(request) && (await auth()).userId) {
      return NextResponse.redirect(
        new URL(authPageReturnPath(request.nextUrl.searchParams), request.url),
      );
    }
  },
  // Checks the session signature on this machine. Without the key, each new
  // instance first fetches it from Clerk, and again every five minutes.
  { jwtKey: process.env.CLERK_JWT_KEY || undefined },
);

export const config = {
  // Everything runs through Clerk except what is listed here: "/" and the
  // public pages, which the CDN serves without starting this function, and API
  // routes that check a token of their own. Clerk's auth() throws on a route
  // this skips, so a route that calls it must never match an exclusion.
  // test/proxy-matcher.test.ts holds both lists.
  matcher: [
    // ".+" rather than ".*" leaves out "/" alone.
    "/((?!_next|(?:blog|docs|changelog|privacy|terms)(?:/|$)|(?:api|trpc)/|\\.well-known/|(?:llms\\.txt|robots\\.txt|sitemap\\.xml|opengraph-image)(?:$|\\?)|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).+)",
    "/(api|trpc)/((?!(?:tailwind-sources|capture|assets|share/pages|mcp(?!/oauth/authorize)|auth)(?:/|$)).*)",
  ],
};
