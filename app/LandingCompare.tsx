"use client";

import { useState, type CSSProperties } from "react";
import styles from "./landing.module.css";

/**
 * An old page and its redesign, one over the other with a handle to drag
 * between them. The handle is a range input laid over the pictures, so it
 * works from the keyboard and by touch.
 */
export default function LandingCompare() {
  const [split, setSplit] = useState(50);
  // The opening sweep eases. Once the reader holds the handle, it tracks them.
  const [isHeld, setIsHeld] = useState(false);
  return (
    <div
      className={styles.compare}
      data-held={isHeld ? "" : undefined}
      style={{ "--split": `${split}%` } as CSSProperties}
    >
      {/* eslint-disable @next/next/no-img-element -- pre-sized WebP, as on the blog */}
      <img
        src="/landing/uses/trattoria-old.webp"
        alt="An old restaurant site with a green menu bar, a small photo, and a visitor counter"
        width={1100}
        height={633}
        loading="lazy"
      />
      <img
        src="/landing/uses/trattoria-new.webp"
        alt="The redesign: a full photo of fresh pasta with a large headline and one button"
        width={1100}
        height={633}
        loading="lazy"
      />
      {/* eslint-enable @next/next/no-img-element */}
      <input
        type="range"
        min={0}
        max={100}
        value={split}
        step="any"
        onChange={(event) => {
          setIsHeld(true);
          setSplit(Number(event.target.value));
        }}
        aria-label="Compare the old page with the new one"
      />
    </div>
  );
}
