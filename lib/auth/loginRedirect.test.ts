import { describe, expect, it } from "bun:test";

import { authPageReturnPath, loginReturnPath } from "./loginRedirect";

describe("loginReturnPath", () => {
  it("returns to the page the proxy bounced a signed-out user from", () => {
    expect(
      loginReturnPath({
        redirectUrl:
          "https://www.wirely.site/mcp/authorize?client_id=abc&state=st4te#top",
      }),
    ).toBe("/mcp/authorize?client_id=abc&state=st4te#top");
    expect(loginReturnPath({ redirectUrl: "https://www.wirely.site/share/tok" })).toBe(
      "/share/tok",
    );
  });

  it("keeps a local next path", () => {
    expect(loginReturnPath({ next: "/wire/123" })).toBe("/wire/123");
    expect(loginReturnPath({ next: "/wire/123", redirectUrl: "https://x.site/setting" })).toBe(
      "/wire/123",
    );
  });

  it("never leaves the site", () => {
    expect(loginReturnPath({ next: "//evil.example/phish" })).toBe("/projects");
    expect(loginReturnPath({ next: "/\\evil.example/phish" })).toBe("/projects");
    expect(loginReturnPath({ next: "https://evil.example/phish" })).toBe("/projects");
    expect(loginReturnPath({ next: "http://wirely.local//evil.example/phish" })).toBe("/projects");
    expect(loginReturnPath({ next: "/%2F/evil.example/phish" })).toBe("/%2F/evil.example/phish");
    expect(loginReturnPath({ redirectUrl: "https://evil.example//evil.example/phish" })).toBe(
      "/projects",
    );
    expect(loginReturnPath({ redirectUrl: "https://evil.example/wire/1" })).toBe("/wire/1");
  });

  it("falls back to home for missing, malformed, or login targets", () => {
    expect(loginReturnPath({})).toBe("/projects");
    expect(loginReturnPath({ redirectUrl: "not a url" })).toBe("/projects");
    expect(loginReturnPath({ next: "/login" })).toBe("/projects");
    expect(loginReturnPath({ redirectUrl: "https://www.wirely.site/login?x=1" })).toBe("/projects");
  });
});

describe("authPageReturnPath", () => {
  const pathFor = (query: string) => authPageReturnPath(new URLSearchParams(query));

  it("carries a landing page draft to the projects page", () => {
    expect(pathFor("prompt=a%20booking%20page")).toBe("/projects?prompt=a%20booking%20page");
    expect(pathFor(`prompt=${"x".repeat(600)}`)).toBe(`/projects?prompt=${"x".repeat(500)}`);
  });

  it("drops the draft when another page was asked for", () => {
    expect(pathFor("next=/wire/123&prompt=hi")).toBe("/wire/123");
  });

  it("falls back to the projects page and never leaves the site", () => {
    expect(pathFor("")).toBe("/projects");
    expect(pathFor("next=//evil.example")).toBe("/projects");
    expect(pathFor("redirect_url=https%3A%2F%2Fwww.wirely.site%2Fsetting%3Ftab%3Dmcp")).toBe("/setting?tab=mcp");
  });
});
