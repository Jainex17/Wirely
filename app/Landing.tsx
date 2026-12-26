import type { ReactNode } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import WirelyMark from "@/components/icons/WirelyMark";
import { SiteFooter } from "@/components/SitePage";
import { CANONICAL_APP_ORIGIN } from "@/lib/appUrl";
import { REPO_URL, SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";
import LandingCanvas from "./LandingCanvas";
import LandingConnect from "./LandingConnect";
import LandingEdit from "./LandingEdit";
import LandingUses from "./LandingUses";
import styles from "./landing.module.css";
import { LANDING_FONT_VARIABLES } from "./landingFonts";

function LandingNav() {
  return (
    <header className={styles.nav}>
      <Link href="/" className={styles.wordmark}>
        <WirelyMark className="size-[22px]" />
        Wirely
      </Link>
      <nav>
        <Link href="/docs">Docs</Link>
        <Link href="/blog">Blog</Link>
        <a href={REPO_URL} target="_blank" rel="noreferrer" className={styles.wideOnly}>
          GitHub
        </a>
        <Link href="/login">Sign in</Link>
      </nav>
    </header>
  );
}

/** One of the plain sections under the canvas: a heading, and its content beside it. */
function Row({
  id,
  title,
  text,
  children,
}: {
  id?: string;
  title: string;
  text?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className={styles.row}>
      <div>
        <h2 className={styles.heading}>{title}</h2>
        {text ? <p>{text}</p> : null}
      </div>
      <div>{children}</div>
    </section>
  );
}

function EditSection() {
  return (
    <section className={styles.section}>
      <LandingEdit />
      <p className={styles.body}>
        Click an element on the canvas and send its link to your agent. It edits that element and
        leaves the rest of the page alone.{" "}
        <Link href="/blog/edit-one-element">How one-element edits work</Link>
      </p>
    </section>
  );
}

// One list feeds the visible FAQ and the FAQPage structured data, so search
// results never quote an answer the page no longer shows.
const FAQ = [
  {
    q: "Does Wirely cost anything?",
    a: "No. There are no plans, credits, or limits on agent calls. Your agent runs on the subscription you already pay for, and Wirely only stores the pages it writes.",
  },
  {
    q: "Which agents work with Wirely?",
    a: "Claude Code, Cursor, Codex, and opencode have setup steps in the docs. Any other client that supports remote MCP servers over streamable HTTP works too.",
  },
  {
    q: "Do I need an API key?",
    a: "Not if you use an agent. A key is only needed to generate pages inside Wirely without an agent. You save it in settings, and Wirely encrypts it before storing it.",
  },
  {
    q: "Can a generated page reach my account?",
    a: "No. Every page renders in a sandboxed iframe without access to the Wirely origin, under a strict Content Security Policy that only allows a short list of script and image hosts.",
  },
  {
    q: "How does a design get into my codebase?",
    a: "You tell your agent which page you picked. It reads the HTML it wrote and builds the screen in your project. It can then capture your running app and get back what differs from the design.",
  },
  {
    q: "Who can see my projects?",
    a: "Only you, until you share it. Invite people by email to edit with you, or send a review link so they can see the pages and pin comments.",
  },
  {
    q: "Can I run Wirely myself?",
    a: "Yes. The source is MIT licensed. You need Bun, a Postgres database, and a Clerk app. The self-hosting guide in the docs lists every step.",
  },
] as const;

// Tells search and AI answer engines what Wirely is, what it costs, and
// where the source lives, in a form they read without parsing the page.
const STRUCTURED_DATA = [
  {
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: SITE_NAME,
    url: CANONICAL_APP_ORIGIN,
    description: SITE_DESCRIPTION,
    applicationCategory: "DesignApplication",
    operatingSystem: "Any",
    browserRequirements: "Requires a modern web browser",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    sameAs: [REPO_URL],
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  },
];

export default function Landing() {
  return (
    <div className={`theme-light ${LANDING_FONT_VARIABLES}`}>
      <script
        type="application/ld+json"
        // Static JSON built above, never user input. The escape keeps a "<"
        // in any string from closing the script tag.
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(STRUCTURED_DATA).replace(/</g, "\\u003c"),
        }}
      />
      <LandingCanvas nav={<LandingNav />}>
        <EditSection />
        <LandingUses />
        <div className={styles.rows}>
          <Row title="Questions">
            <div className={styles.questions}>
              {FAQ.map((item) => (
                <details key={item.q} name="faq">
                  <summary>
                    {item.q}
                    <Plus aria-hidden="true" />
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </Row>
          <Row
            id="connect"
            title="Connect your agent"
            text="Free and open source. It runs on the plan you already pay for."
          >
            <LandingConnect />
          </Row>
        </div>
        <SiteFooter />
      </LandingCanvas>
    </div>
  );
}
