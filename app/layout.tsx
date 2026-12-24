import type { Metadata } from "next";
import { Bricolage_Grotesque } from "next/font/google";
import { Analytics } from "@vercel/analytics/react";
import "./globals.css";
import { CANONICAL_APP_ORIGIN } from "@/lib/appUrl";
import { REVEAL_AT_ONCE_SCRIPT } from "@/lib/revealAtOnce";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE } from "@/lib/site";

const displayFont = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin"],
  display: "swap",
});


export const metadata: Metadata = {
  // Resolves relative canonical URLs to the canonical domain. www is the host
  // the sitemap and all canonicals name, so both hosts must answer with the
  // same instruction: the canonical tag tells crawlers which copy counts even
  // while the apex still serves 200. The Vercel domain config should also 308
  // the apex to www so fetchers never see two live copies in the first place.
  metadataBase: new URL(CANONICAL_APP_ORIGIN),
  alternates: { canonical: "/" },
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  // Link previews in chat apps and social posts. The image comes from
  // app/opengraph-image.tsx, which Next attaches on its own. Title and
  // description stay out of these objects on purpose: Next fills them from
  // each page's own title and description, so /docs previews as /docs. Set
  // them here and every child page would preview as the home page.
  openGraph: { type: "website", siteName: SITE_NAME },
  twitter: { card: "summary_large_image" },
};

/**
 * The shell every page shares. Clerk lives in app/(app)/layout.tsx, so the
 * public pages load none of its scripts.
 */
export default function RootLayout({
  children,
  modal,
}: Readonly<{
  children: React.ReactNode;
  /** Routes opened over the current page, such as settings, from app/@modal. */
  modal: React.ReactNode;
}>) {
  const shouldRenderAnalytics = process.env.VERCEL === "1";

  return (
    <html lang="en" className="dark">
      <body
        className={`${displayFont.variable} antialiased`}
      >
        <script dangerouslySetInnerHTML={{ __html: REVEAL_AT_ONCE_SCRIPT }} />
        {children}
        {modal}
        {shouldRenderAnalytics ? <Analytics /> : null}
      </body>
    </html>
  );
}
