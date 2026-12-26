"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import styles from "./landing.module.css";

/**
 * One tile of the bento. It marks itself `data-seen` the first time a good part
 * of it is on screen, and the CSS plays every entrance inside from that one
 * attribute. Each entrance runs once.
 */
export default function LandingTile({
  title,
  body,
  order,
  className,
  children,
}: {
  title: string;
  body: string;
  /** Place in the entrance, so neighbors arrive one after another. */
  order: number;
  className: string;
  children: ReactNode;
}) {
  const tile = useRef<HTMLLIElement>(null);
  const [isSeen, setIsSeen] = useState(false);

  useEffect(() => {
    const node = tile.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setIsSeen(true);
        observer.disconnect();
      },
      { threshold: 0.25 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <li
      ref={tile}
      className={`${styles.tile} ${className}`}
      data-seen={isSeen ? "" : undefined}
      style={{ "--order": order } as CSSProperties}
    >
      <div className={styles.tileCopy}>
        <h3>{title}</h3>
        <p>{body}</p>
      </div>
      {children}
    </li>
  );
}
