"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import styles from "./landing.module.css";

const step = (index: number) => ({ "--i": index }) as CSSProperties;

const DAYS = [22, 40, 18, 64, 30, 12, 48, 26, 72, 20, 34, 58, 16, 44, 28, 80, 24, 38];
const TODAY = 15;

/** One big number, and the days that led to it. */
const numberLayout = (
  <>
    <rect width="390" height="800" fill="#fff" />
    <g fill="#6f6f6c" fontSize="17">
      <text x="28" y="66">Left in March</text>
      <text x="28" y="180">$71 a day until the 31st</text>
    </g>
    <text x="23" y="147" fill="#111" fontSize="88" fontWeight="700" letterSpacing="-4">$1,284</text>
    {DAYS.map((height, index) => (
      <rect
        key={index}
        className={styles.bar}
        style={step(index)}
        x={28 + index * 18.7}
        y={352 - height * 1.6}
        width="13"
        height={height * 1.6}
        rx="5"
        fill={index === TODAY ? "#ff5a3c" : "#e4e4e1"}
      />
    ))}
    <g fill="#111" fontSize="20">
      <path d="M28 384H362M28 442H362M28 500H362M28 558H362" stroke="#ececea" strokeWidth="2" />
      <text x="28" y="420" fontWeight="600">Corner market</text>
      <text x="362" y="420" textAnchor="end">$32.10</text>
      <text x="28" y="478" fontWeight="600">Train pass</text>
      <text x="362" y="478" textAnchor="end">$64.00</text>
      <text x="28" y="536" fontWeight="600">Coffee</text>
      <text x="362" y="536" textAnchor="end">$4.50</text>
      <text x="28" y="594" fontWeight="600">Pharmacy</text>
      <text x="362" y="594" textAnchor="end">$11.20</text>
    </g>
  </>
);

const BLOCKS = [
  { name: "Rent", amount: "$1,450", fill: "#c9f26b", x: 24, y: 92, width: 342, height: 204, size: 66 },
  { name: "Groceries", amount: "$486", fill: "#ffb3d1", x: 24, y: 306, width: 166, height: 156, size: 40 },
  { name: "Transport", amount: "$212", fill: "#8fd0ff", x: 200, y: 306, width: 166, height: 156, size: 40 },
  { name: "Eating out", amount: "$168", fill: "#ffd45c", x: 24, y: 472, width: 166, height: 156, size: 40 },
  { name: "Savings", amount: "$400", fill: "#fff", x: 200, y: 472, width: 166, height: 156, size: 40 },
] as const;

/** Every category as a block, sized by what it took. */
const blockLayout = (
  <>
    <rect width="390" height="800" fill="#0d0d0f" />
    <g fontSize="18">
      <text x="24" y="66" fill="#fff" fontWeight="600">March</text>
      <text x="366" y="66" fill="#9a9aa0" textAnchor="end">$2,716 spent</text>
    </g>
    {BLOCKS.map(({ name, amount, fill, x, y, width, height, size }, index) => (
      <g key={name} className={styles.pop} style={step(index * 2)} fill="#111">
        <rect x={x} y={y} width={width} height={height} rx="26" fill={fill} />
        <text x={x + 20} y={y + 38} fontSize="18" fontWeight="600">{name}</text>
        <text x={x + 18} y={y + height - 24} fontSize={size} fontWeight="700" letterSpacing="-1.6">
          {amount}
        </text>
      </g>
    ))}
  </>
);

const BUBBLES = [
  { name: "Rent", amount: "$1,450", fill: "#ffe9b8", x: 172, y: 306, r: 132, size: 32 },
  { name: "Food", amount: "$486", fill: "#ff9d6b", x: 312, y: 252, r: 68, size: 23 },
  { name: "Train", amount: "$212", fill: "#f7c6ff", x: 322, y: 392, r: 54, size: 18 },
  { name: "Out", amount: "$168", fill: "#a9e8c9", x: 86, y: 472, r: 58, size: 18 },
  { name: "Save", amount: "$400", fill: "#fff", x: 214, y: 504, r: 66, size: 20 },
] as const;

/** One sentence, with the month as bubbles under it. */
const bubbleLayout = (
  <>
    <rect width="390" height="800" fill="#0f4a3a" />
    <text fill="#f3fff6" fontSize="31" fontWeight="600" letterSpacing="-1">
      <tspan x="26" y="72">Rent is over half</tspan>
      <tspan x="26" y="106">of March.</tspan>
    </text>
    {BUBBLES.map(({ name, amount, fill, x, y, r, size }, index) => (
      <g key={name} className={styles.pop} style={step(index * 2)} fill="#0f2a22" textAnchor="middle">
        <circle cx={x} cy={y} r={r} fill={fill} />
        <text x={x} y={y - size * 0.35} fontSize={size * 0.62}>{name}</text>
        <text x={x} y={y + size * 0.62} fontSize={size} fontWeight="700" letterSpacing="-0.8">
          {amount}
        </text>
      </g>
    ))}
  </>
);

const LAYOUTS: readonly { name: string; art: ReactNode }[] = [
  { name: "One big number", art: numberLayout },
  { name: "Colored blocks", art: blockLayout },
  { name: "Bubbles", art: bubbleLayout },
];

/**
 * One budget app in three layouts. The reader can change which one is picked.
 * The screens are drawn taller than the tile, so its edge always cuts them.
 */
export default function LandingPhones() {
  const [picked, setPicked] = useState(1);
  return (
    <div className={styles.phones} role="group" aria-label="Three layouts of a budget app">
      {LAYOUTS.map(({ name, art }, index) => (
        <div key={name} className={styles.phone} style={step(index)}>
          <button
            type="button"
            aria-label={name}
            aria-pressed={index === picked}
            onClick={() => setPicked(index)}
          >
            <svg viewBox="0 0 390 800" aria-hidden="true">
              {art}
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}
