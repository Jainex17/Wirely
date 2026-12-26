"use client";

import { useState } from "react";
import styles from "./landing.module.css";

// Bar widths and the gaps after them. Decoration, not a real code.
const BARCODE = [3, 2, 2, 4, 5, 3, 2, 2, 3, 4, 2, 2, 5, 3, 3, 2, 2, 4, 3, 3, 5, 2, 2, 3, 2, 4, 3, 2, 5, 4, 2, 2, 3, 4, 2, 3, 5, 2, 2, 4, 3, 2, 3, 2, 5, 3, 2, 4, 2, 3, 2, 2];

const MISTAKES = [
  { id: "gate", label: "Gate", value: "B14", problem: "Too small" },
  { id: "seat", label: "Seat", value: "22A", problem: "Missing" },
] as const;

type MistakeId = (typeof MISTAKES)[number]["id"];

/** A built boarding pass with two mistakes in it. Clicking one has it fixed. */
export default function LandingPass() {
  const [fixed, setFixed] = useState<readonly MistakeId[]>([]);
  const toggle = (id: MistakeId) =>
    setFixed((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );

  const field = ({ id, label, value, problem }: (typeof MISTAKES)[number]) => {
    const isFixed = fixed.includes(id);
    return (
      <button
        type="button"
        className={styles.mistake}
        data-part={id}
        aria-pressed={isFixed}
        aria-label={`${label}: ${problem}. ${isFixed ? "Fixed" : "Fix it"}`}
        onClick={() => toggle(id)}
      >
        <small>{label}</small>
        <strong>{value}</strong>
        <em>{isFixed ? "Fixed" : problem}</em>
      </button>
    );
  };

  return (
    <div className={styles.pass}>
      <div className={styles.passCard}>
        <div className={styles.route}>
          <strong>LIS</strong>
          <i />
          <strong>JFK</strong>
          <small>Lisbon, 9:40</small>
          <small>New York, 12:25</small>
        </div>
        <div className={styles.fields}>
          {field(MISTAKES[0])}
          <p>
            <small>Boards</small>
            <strong>9:05</strong>
          </p>
          {field(MISTAKES[1])}
        </div>
        <div className={styles.barcode} aria-hidden="true">
          {BARCODE.map((width, index) => (
            <i key={index} style={{ flexGrow: width, opacity: index % 2 }} />
          ))}
        </div>
        <div className={styles.scan} />
      </div>
    </div>
  );
}
