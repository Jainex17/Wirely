import LandingChair from "./LandingChair";
import LandingCompare from "./LandingCompare";
import LandingLogo from "./LandingLogo";
import LandingPass from "./LandingPass";
import LandingPhones from "./LandingPhones";
import LandingTile from "./LandingTile";
import styles from "./landing.module.css";

/** What Wirely is for: five jobs, each on a different made-up product that works. */
export default function LandingUses() {
  return (
    <section className={styles.uses}>
      <h2 className={styles.heading}>What it’s good for</h2>
      <ul className={styles.bento}>
        <LandingTile
          order={0}
          className={styles.layouts}
          title="Start a new screen"
          body="Ask for three layouts and pick one before you write any code."
        >
          <LandingPhones />
        </LandingTile>
        <LandingTile
          order={2}
          className={styles.feedback}
          title="Get feedback"
          body="Send a link. People pin comments, and your agent makes the changes."
        >
          <LandingChair />
        </LandingTile>
        <LandingTile
          order={1}
          className={styles.redesign}
          title="Redesign a live site"
          body="Paste the URL, then compare old and new."
        >
          <LandingCompare />
        </LandingTile>
        <LandingTile
          order={1}
          className={styles.build}
          title="Check the build"
          body="Your agent finds what differs from the design."
        >
          <LandingPass />
        </LandingTile>
        <LandingTile
          order={2}
          className={styles.vector}
          title="Draw a logo"
          body="Your agent draws in vectors, so you can move any point yourself."
        >
          <LandingLogo />
        </LandingTile>
      </ul>
    </section>
  );
}
