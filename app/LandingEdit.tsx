"use client";

import { useState } from "react";
import styles from "./landing.module.css";

const REQUESTS = [
  { id: "bigger", label: "Make it bigger" },
  { id: "underlined", label: "Underline it" },
  { id: "filled", label: "Fill it in" },
] as const;

type RequestId = (typeof REQUESTS)[number]["id"];

/**
 * The section headline with one word selected, the way the editor selects an
 * element. Each request changes that word and leaves the rest of the line
 * alone, which is what patch_page does to a page.
 */
export default function LandingEdit() {
  const [applied, setApplied] = useState<readonly RequestId[]>([]);
  const toggle = (id: RequestId) =>
    setApplied((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );

  return (
    <>
      <h2 className={styles.display}>
        Point at one thing. Only{" "}
        <span className={styles.selected} data-edits={applied.join(" ")}>
          that
        </span>{" "}
        changes.
      </h2>
      <div className={styles.requests} role="group" aria-label="Change the selected word">
        {REQUESTS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={applied.includes(id)}
            onClick={() => toggle(id)}
          >
            {label}
          </button>
        ))}
      </div>
    </>
  );
}
