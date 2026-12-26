import WirelyMark from "@/components/icons/WirelyMark";
import { REPO_URL } from "@/lib/site";
import styles from "./landing.module.css";

/**
 * Six designs of the landing page's own hero, laid out on the canvas as three
 * columns by two rows. The styles for each live in landing.module.css under
 * its id.
 */
export const DIRECTIONS = [
  { id: "poster", name: "Poster" },
  { id: "plain", name: "Plain" },
  { id: "shapes", name: "Shapes" },
  { id: "terminal", name: "Terminal" },
  { id: "pixel", name: "Pixel" },
  { id: "serif", name: "Serif" },
] as const;

export type DirectionId = (typeof DIRECTIONS)[number]["id"];

/**
 * The hero copy in one direction. Every direction sets the same words, so only
 * the design differs. The picked hero is live and holds the page's h1. The rest are
 * pictures of a page: hidden from assistive tech and out of the tab order.
 */
export function DirectionHero({ id, isLive }: { id: DirectionId; isLive: boolean }) {
  const Title = isLive ? "h1" : "p";
  return (
    <div className={styles.hero} inert={!isLive} aria-hidden={!isLive}>
      {id === "shapes" ? <WirelyMark className={styles.shapes} /> : null}
      <Title className={styles.title}>The design canvas for your coding agent</Title>
      <p className={styles.lead}>
        Free and open source. Ask Claude Code, Cursor, or Codex for three directions, pick one, and
        your agent builds it.
      </p>
      <div className={styles.actions}>
        <a href="#connect" className={styles.primary}>
          Connect your agent
        </a>
        <a href={REPO_URL} target="_blank" rel="noreferrer" className={styles.secondary}>
          View on GitHub
        </a>
      </div>
    </div>
  );
}
