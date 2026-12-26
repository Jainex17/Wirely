"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import styles from "./landing.module.css";
import { DIRECTIONS, DirectionHero, type DirectionId } from "./landingDirections";

const COLUMNS = 3;

/**
 * The landing page's frame. It opens on one design of the hero, and scrolling
 * pulls the camera back until all six are on the canvas. Picking one sets the
 * colors and display face for everything passed as `children`, and scrolling
 * back up lands in that design.
 *
 * The camera is a CSS scroll-driven animation. Browsers without those, and
 * readers who ask for less motion, get the same two states switched by an
 * IntersectionObserver.
 */
export default function LandingCanvas({
  nav,
  children,
}: {
  nav: ReactNode;
  children: ReactNode;
}) {
  const [picked, setPicked] = useState<DirectionId>("plain");
  const [isPulledBack, setIsPulledBack] = useState(false);
  const section = useRef<HTMLElement>(null);
  const halfway = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const marker = halfway.current;
    if (!marker) return;
    // Everything above the window counts as inside it, so a jump from the end of
    // the page to the top still crosses the edge and is reported.
    const observer = new IntersectionObserver(
      ([entry]) => setIsPulledBack(entry.isIntersecting),
      { rootMargin: "100000px 0px 0px 0px" },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, []);

  const index = DIRECTIONS.findIndex((direction) => direction.id === picked);
  const camera = {
    "--column": index % COLUMNS,
    "--row": Math.floor(index / COLUMNS),
  } as CSSProperties;

  return (
    <div className={styles.page} data-direction={picked}>
      <section ref={section} className={styles.zoom} aria-label="Six directions for this page">
        <div ref={halfway} className={styles.halfway} aria-hidden="true" />
        <div className={styles.stage} data-pulled-back={isPulledBack ? "" : undefined}>
          {nav}
          <div className={styles.opening}>
            <div className={styles.plane} style={camera}>
              {DIRECTIONS.map(({ id, name }) => (
                <div
                  key={id}
                  className={styles.frame}
                  data-direction={id}
                  data-picked={id === picked ? "" : undefined}
                >
                  <span className={styles.label} aria-hidden="true">
                    {name}
                  </span>
                  <DirectionHero id={id} isLive={id === picked} />
                  {id === picked ? null : (
                    <button
                      type="button"
                      className={styles.pick}
                      aria-label={`Use the ${name} direction for this page`}
                      onClick={() => setPicked(id)}
                      onFocus={(event) => {
                        // Tabbing here from the hero would focus a frame that
                        // is still off screen, so bring the whole canvas in.
                        if (event.currentTarget.matches(":focus-visible"))
                          section.current?.scrollIntoView({ block: "end" });
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className={styles.caption}>
            <h2>Six directions for one page. Pick one.</h2>
            <p>The rest of this page changes to match it.</p>
          </div>
        </div>
      </section>
      {children}
    </div>
  );
}
