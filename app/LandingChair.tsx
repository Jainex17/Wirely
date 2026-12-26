"use client";

import { useState, type CSSProperties } from "react";
import { Check } from "lucide-react";
import styles from "./landing.module.css";

/** `dye` multiplies over the photo's cream fabric, so it is lighter than the swatch. */
const COLORS = [
  { name: "Cream", swatch: "#f1ece2", dye: "#ffffff" },
  { name: "Moss", swatch: "#3f6b52", dye: "#4a8062" },
  { name: "Rust", swatch: "#c4643a", dye: "#d67046" },
  { name: "Ink", swatch: "#27303f", dye: "#3a4862" },
] as const;

/**
 * A shop page after its comment was handled: Ines asked for a color picker, and
 * here it is. It works, and using it answers the comment.
 */
export default function LandingChair() {
  const [index, setIndex] = useState(0);
  const [isAnswered, setIsAnswered] = useState(false);
  const color = COLORS[index];
  return (
    <div className={styles.shop} style={{ "--dye": color.dye } as CSSProperties}>
      <div className={styles.photo}>
        {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized WebP, as on the blog */}
        <img
          src="/landing/uses/chair.webp"
          alt="A small buttoned armchair with turned white legs"
          width={842}
          height={1824}
          loading="lazy"
        />
        <div className={styles.dye} />
      </div>
      <span className={styles.marker} data-answered={isAnswered ? "" : undefined} aria-hidden="true">
        {isAnswered ? <Check strokeWidth={3} /> : null}
      </span>
      <p className={styles.remark} aria-live="polite">
        <strong>Ines</strong>
        <span key={isAnswered ? color.name : "question"}>
          {isAnswered ? `${color.name} looks great. Ship it.` : "Can people pick a color here?"}
        </span>
      </p>
      <div className={styles.product}>
        <p>
          <strong>Milo chair</strong>
          <span>$340, in {color.name.toLowerCase()}</span>
        </p>
        <div role="group" aria-label="Chair color">
          {COLORS.map(({ name, swatch }, position) => (
            <button
              key={name}
              type="button"
              aria-label={name}
              aria-pressed={position === index}
              style={{ "--swatch": swatch, "--i": position } as CSSProperties}
              onClick={() => {
                setIndex(position);
                setIsAnswered(true);
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
